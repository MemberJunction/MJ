-- =============================================================================
-- MemberJunction Core — Record Digests & Distributed Record Processes
-- Target file: migrations/v6/V202612291835__v6.3.x__Record_Digests_And_Processes.sql
-- Paired PG:   migrations-pg/v6/V202612291835__v6.3.x__Record_Digests_And_Processes.pg.sql
--              (generated deterministically via `mj migrate convert --split --bake-codegen`)
--
-- Scope (Lean v1 Staging):
--   1. Core Record Digests entities:
--      - RecordDigestType       (MJ: Record Digest Types)
--      - RecordDigestTypeSource (MJ: Record Digest Type Sources)
--      - RecordDigestEpoch      (MJ: Record Digest Epochs)
--      - RecordDigestDocument   (MJ: Record Digest Documents)
--      - RecordDigest           (MJ: Record Digests)
--      - RecordDigestCitation   (MJ: Record Digest Citations)
--      - RecordDigestRequest    (MJ: Record Digest Requests)
--   2. Record Process queue execution, RSP-1 control intent & spread scheduling:
--      - Extends RecordProcess (ExecutionMode, WorkQueueTopicID, WorkQueueSubscriptionID,
--        RunAsUserID, RunCostCapUSD, CostCurrency, ScheduleMode, SpreadSlotSeed,
--        MissedRunPolicy, WorkType += Record Digest)
--      - Extends ProcessRun (ControlIntent, ControlGeneration, ExecutionMode,
--        CostCapUSD, ReservedCostUSD, SettledCostUSD, UnchangedSkippedCount,
--        ReviewHoldCount, SourceType += Queue)
--      - Creates ProcessRunItem       (MJ: Process Run Items)
--      - Creates ProcessScheduleState (MJ: Process Schedule States)
-- =============================================================================

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestType] (
    [ID]                     UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestType_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]               UNIQUEIDENTIFIER NOT NULL,
    [TypeKey]                NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Name]                   NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]            NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Purpose]                NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Instructions]           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [TargetWords]            INT NOT NULL
        CONSTRAINT [DF_RecordDigestType_TargetWords] DEFAULT (500),
    [AgentID]                UNIQUEIDENTIFIER NULL,
    [PromptID]               UNIQUEIDENTIFIER NULL,
    [RunAsUserID]            UNIQUEIDENTIFIER NOT NULL,
    [ReaderRoleID]           UNIQUEIDENTIFIER NOT NULL,
    [BuilderRoleID]          UNIQUEIDENTIFIER NULL,
    [OwnerApp]               NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestType_OwnerApp] DEFAULT (N'MJ Core'),
    [MaxCostUSD]             DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_RecordDigestType_MaxCostUSD] DEFAULT (0.350000),
    [MaxDurationSeconds]     INT NOT NULL
        CONSTRAINT [DF_RecordDigestType_MaxDurationSeconds] DEFAULT (60),
    [MaxDepth]               INT NOT NULL
        CONSTRAINT [DF_RecordDigestType_MaxDepth] DEFAULT (2),
    [MaxRecords]             INT NOT NULL
        CONSTRAINT [DF_RecordDigestType_MaxRecords] DEFAULT (50),
    [IdentityMatchThreshold] DECIMAL(5, 4) NOT NULL
        CONSTRAINT [DF_RecordDigestType_IdentityMatchThreshold] DEFAULT (0.8500),
    [AllowPartialResults]    BIT NOT NULL
        CONSTRAINT [DF_RecordDigestType_AllowPartialResults] DEFAULT (0),
    [PolicyJSON]             NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Revision]               INT NOT NULL
        CONSTRAINT [DF_RecordDigestType_Revision] DEFAULT (1),
    [Status]                 NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestType_Status] DEFAULT (N'Draft'),
    CONSTRAINT [PK_RecordDigestType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestType_Entity_TypeKey] UNIQUE ([EntityID], [TypeKey]),
    CONSTRAINT [FK_RecordDigestType_Entity] FOREIGN KEY ([EntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_RecordDigestType_Agent] FOREIGN KEY ([AgentID]) REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID]),
    CONSTRAINT [FK_RecordDigestType_Prompt] FOREIGN KEY ([PromptID]) REFERENCES [${flyway:defaultSchema}].[AIPrompt]([ID]),
    CONSTRAINT [FK_RecordDigestType_RunAsUser] FOREIGN KEY ([RunAsUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_RecordDigestType_ReaderRole] FOREIGN KEY ([ReaderRoleID]) REFERENCES [${flyway:defaultSchema}].[Role]([ID]),
    CONSTRAINT [FK_RecordDigestType_BuilderRole] FOREIGN KEY ([BuilderRoleID]) REFERENCES [${flyway:defaultSchema}].[Role]([ID]),
    CONSTRAINT [CK_RecordDigestType_Status] CHECK ([Status] IN (N'Draft', N'Active', N'Archived')),
    CONSTRAINT [CK_RecordDigestType_Bounds] CHECK (
        [TargetWords] > 0 AND
        [MaxCostUSD] >= 0 AND
        [MaxDurationSeconds] > 0 AND
        [MaxDepth] >= 0 AND
        [MaxRecords] > 0 AND
        [IdentityMatchThreshold] >= 0 AND [IdentityMatchThreshold] <= 1 AND
        [Revision] >= 1
    )
);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] (
    [ID]                 UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestTypeSource_ID] DEFAULT (NEWSEQUENTIALID()),
    [RecordDigestTypeID] UNIQUEIDENTIFIER NOT NULL,
    [SourceKey]          NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [OwnerApp]           NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestTypeSource_OwnerApp] DEFAULT (N'MJ Core'),
    [Kind]               NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ProviderKey]        NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ProviderVersion]    NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SourceEntityID]     UNIQUEIDENTIFIER NULL,
    [PathExpression]     NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [FilterExpression]   NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AllowedFieldsJSON]  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Guidance]           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Sequence]           INT NOT NULL
        CONSTRAINT [DF_RecordDigestTypeSource_Sequence] DEFAULT (100),
    [TrustTier]          NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestTypeSource_TrustTier] DEFAULT (N'Medium'),
    [IdentityThreshold]  DECIMAL(5, 4) NULL,
    [MaxRecords]         INT NULL,
    [MaxDepth]           INT NULL,
    [MaxCostUSD]         DECIMAL(18, 6) NULL,
    [ConfigurationJSON]  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Enabled]            BIT NOT NULL
        CONSTRAINT [DF_RecordDigestTypeSource_Enabled] DEFAULT (1),
    CONSTRAINT [PK_RecordDigestTypeSource] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestTypeSource_Type_App_Key] UNIQUE ([RecordDigestTypeID], [OwnerApp], [SourceKey]),
    CONSTRAINT [FK_RecordDigestTypeSource_Type] FOREIGN KEY ([RecordDigestTypeID]) REFERENCES [${flyway:defaultSchema}].[RecordDigestType]([ID]),
    CONSTRAINT [FK_RecordDigestTypeSource_SourceEntity] FOREIGN KEY ([SourceEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordDigestTypeSource_Kind] CHECK ([Kind] IN (N'ForeignKey', N'Graph', N'Semantic', N'Web', N'Plugin')),
    CONSTRAINT [CK_RecordDigestTypeSource_TrustTier] CHECK ([TrustTier] IN (N'High', N'Medium', N'Low', N'External', N'First Person'))
);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] (
    [ID]               UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestEpoch_ID] DEFAULT (NEWSEQUENTIALID()),
    [ScopeKind]        NVARCHAR(40) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ScopeKey]         NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Generation]       BIGINT NOT NULL
        CONSTRAINT [DF_RecordDigestEpoch_Generation] DEFAULT (1),
    [LastReason]       NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AdvancedByUserID] UNIQUEIDENTIFIER NULL,
    [AdvancedAt]       DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_RecordDigestEpoch_AdvancedAt] DEFAULT (GETUTCDATE()),
    CONSTRAINT [PK_RecordDigestEpoch] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestEpoch_Scope] UNIQUE ([ScopeKind], [ScopeKey]),
    CONSTRAINT [FK_RecordDigestEpoch_User] FOREIGN KEY ([AdvancedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_RecordDigestEpoch_ScopeKind] CHECK ([ScopeKind] IN (N'Global', N'Entity', N'Role', N'App', N'Source', N'Subject', N'Consent', N'License', N'Purpose')),
    CONSTRAINT [CK_RecordDigestEpoch_Generation] CHECK ([Generation] >= 1)
);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestDocument] (
    [ID]                      UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestDocument_ID] DEFAULT (NEWSEQUENTIALID()),
    [RecordDigestTypeID]      UNIQUEIDENTIFIER NOT NULL,
    [EntityID]                UNIQUEIDENTIFIER NOT NULL,
    [RecordID]                NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ProfileHash]             NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [AudienceProfileJSON]     NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ArtifactID]              UNIQUEIDENTIFIER NULL,
    [RecordArtifactID]        UNIQUEIDENTIFIER NULL,
    [LatestDigestID]          UNIQUEIDENTIFIER NULL,
    [LatestArtifactVersionID] UNIQUEIDENTIFIER NULL,
    [CurrentGeneration]       BIGINT NOT NULL
        CONSTRAINT [DF_RecordDigestDocument_CurrentGeneration] DEFAULT (0),
    [Status]                  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestDocument_Status] DEFAULT (N'Active'),
    CONSTRAINT [PK_RecordDigestDocument] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestDocument_Identity] UNIQUE ([RecordDigestTypeID], [EntityID], [RecordID], [ProfileHash]),
    CONSTRAINT [FK_RecordDigestDocument_Type] FOREIGN KEY ([RecordDigestTypeID]) REFERENCES [${flyway:defaultSchema}].[RecordDigestType]([ID]),
    CONSTRAINT [FK_RecordDigestDocument_Entity] FOREIGN KEY ([EntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_RecordDigestDocument_Artifact] FOREIGN KEY ([ArtifactID]) REFERENCES [${flyway:defaultSchema}].[Artifact]([ID]),
    CONSTRAINT [FK_RecordDigestDocument_RecordArtifact] FOREIGN KEY ([RecordArtifactID]) REFERENCES [${flyway:defaultSchema}].[RecordArtifact]([ID]),
    CONSTRAINT [FK_RecordDigestDocument_LatestArtifactVersion] FOREIGN KEY ([LatestArtifactVersionID]) REFERENCES [${flyway:defaultSchema}].[ArtifactVersion]([ID]),
    CONSTRAINT [CK_RecordDigestDocument_Status] CHECK ([Status] IN (N'Active', N'Revoked', N'Archived'))
);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigest] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigest_ID] DEFAULT (NEWSEQUENTIALID()),
    [DocumentID]                 UNIQUEIDENTIFIER NOT NULL,
    [RecordDigestTypeID]         UNIQUEIDENTIFIER NOT NULL,
    [EntityID]                   UNIQUEIDENTIFIER NOT NULL,
    [RecordID]                   NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Generation]                 BIGINT NOT NULL
        CONSTRAINT [DF_RecordDigest_Generation] DEFAULT (1),
    [VersionNumber]              INT NOT NULL
        CONSTRAINT [DF_RecordDigest_VersionNumber] DEFAULT (1),
    [RequestedByUserID]          UNIQUEIDENTIFIER NOT NULL,
    [BuiltAsUserID]              UNIQUEIDENTIFIER NOT NULL,
    [ProcessRunID]               UNIQUEIDENTIFIER NULL,
    [AgentRunID]                 UNIQUEIDENTIFIER NULL,
    [ArtifactVersionID]          UNIQUEIDENTIFIER NULL,
    [SourceHash]                 NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RecipeHash]                 NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PolicyHash]                 NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EpochVectorJSON]            NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [InputManifestJSON]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PendingDisambiguationsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [CheckpointJSON]             NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Status]                     NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigest_Status] DEFAULT (N'Queued'),
    [LimitReason]                NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EstimatedCostUSD]           DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_RecordDigest_EstimatedCostUSD] DEFAULT (0),
    [ActualCostUSD]              DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_RecordDigest_ActualCostUSD] DEFAULT (0),
    [RecordsExamined]            INT NOT NULL
        CONSTRAINT [DF_RecordDigest_RecordsExamined] DEFAULT (0),
    [SourceCount]                INT NOT NULL
        CONSTRAINT [DF_RecordDigest_SourceCount] DEFAULT (0),
    [StartedAt]                  DATETIMEOFFSET NULL,
    [CompletedAt]                DATETIMEOFFSET NULL,
    [AsOfAt]                     DATETIMEOFFSET NULL,
    [ErrorMessage]               NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_RecordDigest] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigest_Document_Generation] UNIQUE ([DocumentID], [Generation]),
    CONSTRAINT [FK_RecordDigest_Document] FOREIGN KEY ([DocumentID]) REFERENCES [${flyway:defaultSchema}].[RecordDigestDocument]([ID]),
    CONSTRAINT [FK_RecordDigest_Type] FOREIGN KEY ([RecordDigestTypeID]) REFERENCES [${flyway:defaultSchema}].[RecordDigestType]([ID]),
    CONSTRAINT [FK_RecordDigest_Entity] FOREIGN KEY ([EntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_RecordDigest_RequestedByUser] FOREIGN KEY ([RequestedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_RecordDigest_BuiltAsUser] FOREIGN KEY ([BuiltAsUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_RecordDigest_ProcessRun] FOREIGN KEY ([ProcessRunID]) REFERENCES [${flyway:defaultSchema}].[ProcessRun]([ID]),
    CONSTRAINT [FK_RecordDigest_AgentRun] FOREIGN KEY ([AgentRunID]) REFERENCES [${flyway:defaultSchema}].[AIAgentRun]([ID]),
    CONSTRAINT [FK_RecordDigest_ArtifactVersion] FOREIGN KEY ([ArtifactVersionID]) REFERENCES [${flyway:defaultSchema}].[ArtifactVersion]([ID]),
    CONSTRAINT [CK_RecordDigest_Status] CHECK ([Status] IN (N'Queued', N'Collecting', N'Identity Review', N'Writing', N'Ready', N'Unchanged', N'Limited', N'Failed', N'Cancelled', N'Revoked')),
    CONSTRAINT [CK_RecordDigest_LimitReason] CHECK ([LimitReason] IN (N'None', N'Cost Cap', N'Time Limit', N'Depth Limit', N'Record Limit'))
);
GO

CREATE NONCLUSTERED INDEX [IX_RecordDigest_Status]
ON [${flyway:defaultSchema}].[RecordDigest] ([Status]);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestCitation] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_ID] DEFAULT (NEWSEQUENTIALID()),
    [RecordDigestID]      UNIQUEIDENTIFIER NOT NULL,
    [ClaimNumber]         INT NOT NULL,
    [Sequence]            INT NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_Sequence] DEFAULT (1),
    [SourceKey]           NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceKind]          NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [OwnerApp]            NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_OwnerApp] DEFAULT (N'MJ Core'),
    [SourceEntityID]      UNIQUEIDENTIFIER NULL,
    [SourceRecordID]      NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SourceURI]           NVARCHAR(2000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EvidenceLocator]     NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EvidenceFingerprint] NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ClaimText]           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ExcerptText]         NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceDate]          DATETIMEOFFSET NULL,
    [ObservedAt]          DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_ObservedAt] DEFAULT (GETUTCDATE()),
    [IdentityStatus]      NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_IdentityStatus] DEFAULT (N'Confirmed'),
    [ConfidenceScore]     DECIMAL(5, 4) NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_ConfidenceScore] DEFAULT (1.0000),
    [TrustTier]           NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestCitation_TrustTier] DEFAULT (N'High'),
    [AccessRuleLabel]     NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConflictDisposition] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_RecordDigestCitation] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestCitation_Digest_Claim_Seq] UNIQUE ([RecordDigestID], [ClaimNumber], [Sequence]),
    CONSTRAINT [FK_RecordDigestCitation_Digest] FOREIGN KEY ([RecordDigestID]) REFERENCES [${flyway:defaultSchema}].[RecordDigest]([ID]),
    CONSTRAINT [FK_RecordDigestCitation_SourceEntity] FOREIGN KEY ([SourceEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordDigestCitation_SourceKind] CHECK ([SourceKind] IN (N'ForeignKey', N'Graph', N'Semantic', N'Web', N'Plugin')),
    CONSTRAINT [CK_RecordDigestCitation_IdentityStatus] CHECK ([IdentityStatus] IN (N'Internal', N'Confirmed', N'User Confirmed', N'Held', N'Rejected')),
    CONSTRAINT [CK_RecordDigestCitation_TrustTier] CHECK ([TrustTier] IN (N'High', N'Medium', N'Low', N'External', N'First Person'))
);
GO

CREATE TABLE [${flyway:defaultSchema}].[RecordDigestRequest] (
    [ID]                UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_RecordDigestRequest_ID] DEFAULT (NEWSEQUENTIALID()),
    [DocumentID]        UNIQUEIDENTIFIER NOT NULL,
    [RecordDigestID]    UNIQUEIDENTIFIER NULL,
    [RequestedByUserID] UNIQUEIDENTIFIER NOT NULL,
    [IdempotencyKey]    NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [MaxAgeSeconds]     INT NULL,
    [ForceRefresh]      BIT NOT NULL
        CONSTRAINT [DF_RecordDigestRequest_ForceRefresh] DEFAULT (0),
    [Status]            NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordDigestRequest_Status] DEFAULT (N'Pending'),
    [CompletedAt]       DATETIMEOFFSET NULL,
    CONSTRAINT [PK_RecordDigestRequest] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_RecordDigestRequest_User_Idempotency] UNIQUE ([RequestedByUserID], [IdempotencyKey]),
    CONSTRAINT [FK_RecordDigestRequest_Document] FOREIGN KEY ([DocumentID]) REFERENCES [${flyway:defaultSchema}].[RecordDigestDocument]([ID]),
    CONSTRAINT [FK_RecordDigestRequest_Digest] FOREIGN KEY ([RecordDigestID]) REFERENCES [${flyway:defaultSchema}].[RecordDigest]([ID]),
    CONSTRAINT [FK_RecordDigestRequest_User] FOREIGN KEY ([RequestedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_RecordDigestRequest_Status] CHECK ([Status] IN (N'Pending', N'Joined', N'Completed', N'Cancelled', N'Failed'))
);
GO

-- =============================================================================
-- Record Processes: Queue Execution, RSP-1 Control Intent & Spread Scheduling
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[RecordProcess]
ADD [ExecutionMode]           NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordProcess_ExecutionMode] DEFAULT (N'InMemory'),
    [WorkQueueTopicID]        UNIQUEIDENTIFIER NULL,
    [WorkQueueSubscriptionID] UNIQUEIDENTIFIER NULL,
    [RunAsUserID]             UNIQUEIDENTIFIER NULL,
    [RunCostCapUSD]           DECIMAL(18, 6) NULL,
    [CostCurrency]            NVARCHAR(10) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordProcess_CostCurrency] DEFAULT (N'USD'),
    [ScheduleMode]            NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordProcess_ScheduleMode] DEFAULT (N'Cron'),
    [SpreadSlotSeed]          NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [MissedRunPolicy]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordProcess_MissedRunPolicy] DEFAULT (N'RunOnce'),
    CONSTRAINT [FK_RecordProcess_WorkQueueTopic] FOREIGN KEY ([WorkQueueTopicID]) REFERENCES [${flyway:defaultSchema}].[WorkQueueTopic]([ID]),
    CONSTRAINT [FK_RecordProcess_WorkQueueSubscription] FOREIGN KEY ([WorkQueueSubscriptionID]) REFERENCES [${flyway:defaultSchema}].[WorkQueueSubscription]([ID]),
    CONSTRAINT [FK_RecordProcess_RunAsUser] FOREIGN KEY ([RunAsUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_RecordProcess_ExecutionMode] CHECK ([ExecutionMode] IN (N'InMemory', N'Queue')),
    CONSTRAINT [CK_RecordProcess_ScheduleMode] CHECK ([ScheduleMode] IN (N'Cron', N'LastDay', N'Evenly Spread Weekly', N'Evenly Spread Monthly', N'Evenly Spread Quarterly')),
    CONSTRAINT [CK_RecordProcess_MissedRunPolicy] CHECK ([MissedRunPolicy] IN (N'Skip', N'RunOnce', N'RunAll'));
GO

ALTER TABLE [${flyway:defaultSchema}].[RecordProcess]
DROP CONSTRAINT [CK_RecordProcess_WorkType];
GO

ALTER TABLE [${flyway:defaultSchema}].[RecordProcess]
ADD CONSTRAINT [CK_RecordProcess_WorkType]
CHECK ([WorkType] IN (N'Action', N'Agent', N'Clone', N'FieldRules', N'Infer', N'ML Model', N'Pipeline Stage', N'Record Digest'));
GO

ALTER TABLE [${flyway:defaultSchema}].[ProcessRun]
ADD [ControlIntent]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ProcessRun_ControlIntent] DEFAULT (N'None'),
    [ControlGeneration]     BIGINT NOT NULL
        CONSTRAINT [DF_ProcessRun_ControlGeneration] DEFAULT (1),
    [ExecutionMode]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ProcessRun_ExecutionMode] DEFAULT (N'InMemory'),
    [CostCapUSD]            DECIMAL(18, 6) NULL,
    [ReservedCostUSD]       DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_ProcessRun_ReservedCostUSD] DEFAULT (0),
    [SettledCostUSD]        DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_ProcessRun_SettledCostUSD] DEFAULT (0),
    [UnchangedSkippedCount] INT NOT NULL
        CONSTRAINT [DF_ProcessRun_UnchangedSkippedCount] DEFAULT (0),
    [ReviewHoldCount]       INT NOT NULL
        CONSTRAINT [DF_ProcessRun_ReviewHoldCount] DEFAULT (0),
    CONSTRAINT [CK_ProcessRun_ControlIntent] CHECK ([ControlIntent] IN (N'None', N'Pause', N'Cancel')),
    CONSTRAINT [CK_ProcessRun_ExecutionMode] CHECK ([ExecutionMode] IN (N'InMemory', N'Queue'));
GO

ALTER TABLE [${flyway:defaultSchema}].[ProcessRun]
DROP CONSTRAINT [CK_ProcessRun_SourceType];
GO

ALTER TABLE [${flyway:defaultSchema}].[ProcessRun]
ADD CONSTRAINT [CK_ProcessRun_SourceType]
CHECK ([SourceType] IN (N'Array', N'Filter', N'Keyset', N'List', N'Queue', N'SingleRecord', N'View'));
GO

CREATE TABLE [${flyway:defaultSchema}].[ProcessRunItem] (
    [ID]                UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_ProcessRunItem_ID] DEFAULT (NEWSEQUENTIALID()),
    [ProcessRunID]      UNIQUEIDENTIFIER NOT NULL,
    [EntityID]          UNIQUEIDENTIFIER NOT NULL,
    [RecordID]          NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Sequence]          INT NOT NULL
        CONSTRAINT [DF_ProcessRunItem_Sequence] DEFAULT (0),
    [LogicalItemKey]    NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Status]            NVARCHAR(25) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ProcessRunItem_Status] DEFAULT (N'Queued'),
    [AttemptCount]      INT NOT NULL
        CONSTRAINT [DF_ProcessRunItem_AttemptCount] DEFAULT (0),
    [WorkerID]          NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LeaseToken]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LeaseExpiresAt]    DATETIMEOFFSET NULL,
    [FencedGeneration]  BIGINT NOT NULL
        CONSTRAINT [DF_ProcessRunItem_FencedGeneration] DEFAULT (1),
    [ReservedCostUSD]   DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_ProcessRunItem_ReservedCostUSD] DEFAULT (0),
    [SettledCostUSD]    DECIMAL(18, 6) NOT NULL
        CONSTRAINT [DF_ProcessRunItem_SettledCostUSD] DEFAULT (0),
    [SourceHash]        NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ResultPayloadJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ErrorMessage]      NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [StartedAt]         DATETIMEOFFSET NULL,
    [CompletedAt]       DATETIMEOFFSET NULL,
    CONSTRAINT [PK_ProcessRunItem] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_ProcessRunItem_Run_Key] UNIQUE ([ProcessRunID], [LogicalItemKey]),
    CONSTRAINT [FK_ProcessRunItem_ProcessRun] FOREIGN KEY ([ProcessRunID]) REFERENCES [${flyway:defaultSchema}].[ProcessRun]([ID]),
    CONSTRAINT [FK_ProcessRunItem_Entity] FOREIGN KEY ([EntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_ProcessRunItem_Status] CHECK ([Status] IN (N'Queued', N'Leased', N'Completed', N'Skipped Unchanged', N'Review Hold', N'Failed', N'Cancelled'))
);
GO

CREATE NONCLUSTERED INDEX [IX_ProcessRunItem_Status]
ON [${flyway:defaultSchema}].[ProcessRunItem] ([Status]);
GO

CREATE TABLE [${flyway:defaultSchema}].[ProcessScheduleState] (
    [ID]                   UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_ID] DEFAULT (NEWSEQUENTIALID()),
    [RecordProcessID]      UNIQUEIDENTIFIER NOT NULL,
    [PeriodKey]            NVARCHAR(40) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SlotIndex]            INT NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_SlotIndex] DEFAULT (0),
    [SlotCount]            INT NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_SlotCount] DEFAULT (1),
    [Timezone]             NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_Timezone] DEFAULT (N'UTC'),
    [OccurrenceKey]        NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ProcessRunID]         UNIQUEIDENTIFIER NULL,
    [Status]               NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_Status] DEFAULT (N'Scheduled'),
    [ScheduledForAt]       DATETIMEOFFSET NOT NULL,
    [CompletedAt]          DATETIMEOFFSET NULL,
    [PlannedRecordCount]   INT NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_PlannedRecordCount] DEFAULT (0),
    [ProcessedRecordCount] INT NOT NULL
        CONSTRAINT [DF_ProcessScheduleState_ProcessedRecordCount] DEFAULT (0),
    CONSTRAINT [PK_ProcessScheduleState] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_ProcessScheduleState_Process_Occurrence] UNIQUE ([RecordProcessID], [OccurrenceKey]),
    CONSTRAINT [FK_ProcessScheduleState_RecordProcess] FOREIGN KEY ([RecordProcessID]) REFERENCES [${flyway:defaultSchema}].[RecordProcess]([ID]),
    CONSTRAINT [FK_ProcessScheduleState_ProcessRun] FOREIGN KEY ([ProcessRunID]) REFERENCES [${flyway:defaultSchema}].[ProcessRun]([ID]),
    CONSTRAINT [CK_ProcessScheduleState_Status] CHECK ([Status] IN (N'Scheduled', N'Running', N'Completed', N'Skipped', N'Failed'))
);
GO

-- =============================================================================
-- Extended Properties (Table and Non-Key Column Descriptions)
-- =============================================================================

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Reusable recipe defining how to synthesize a dated, cited Record Digest for a target entity and purpose.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Stable unique key identifying this digest type within its target entity (for example common.person.professional).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'TypeKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Display name for this Record Digest type.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Name';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional administrative description of this digest type.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Description';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Intended purpose governing evidence selection, conflict resolution, and audience suitability.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Purpose';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Synthesis instructions provided to the digest writer.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Instructions';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Target length of the synthesized digest document in words.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'TargetWords';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Owning application or OpenApp package that installed this digest type.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'OwnerApp';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum authorized USD cost ceiling for building one digest instance.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'MaxCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum wall-clock duration in seconds before evidence collection halts.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'MaxDurationSeconds';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum relationship traversal depth permitted during evidence collection.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'MaxDepth';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum total related records examined per digest build.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'MaxRecords';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Minimum identity match confidence required (default 0.85) before external or semantic evidence enters the digest.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'IdentityMatchThreshold';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Whether a run that hits a cost, time, depth, or record limit may publish a clearly labeled partial digest.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'AllowPartialResults';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional JSON policy configuration (exclusions, audience projections, field redaction rules).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'PolicyJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Monotonically increasing revision number of this digest type recipe.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Revision';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of the digest type (Draft, Active, Archived).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestType', @level2type = N'COLUMN', @level2name = N'Status';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Explicitly allowlisted evidence source contributed by MJ Core or an OpenApp to a Record Digest Type.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Stable identifier for this source within the digest type and owning app.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'SourceKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Owning application or OpenApp package that contributed this source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'OwnerApp';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Evidence source family (ForeignKey, Graph, Semantic, Web, Plugin).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'Kind';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Registered IRecordDigestSourceProvider key implementing this source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'ProviderKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Version string of the registered source provider.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'ProviderVersion';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Allowlisted relationship path expression (for example Entity.JoinField) for ForeignKey or Graph traversal.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'PathExpression';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional safe filter predicate restricting candidate records from this source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'FilterExpression';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'JSON array of explicitly allowlisted field names permitted for projection from this source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'AllowedFieldsJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Source-specific guidance provided to the evidence ranker and writer.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'Guidance';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Execution and display priority order (lower values run first).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'Sequence';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Trust classification of evidence produced by this source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'TrustTier';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional stricter identity match threshold overriding the parent digest type threshold.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'IdentityThreshold';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional per-source maximum records limit (cannot exceed parent type MaxRecords).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'MaxRecords';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional per-source maximum traversal depth (cannot exceed parent type MaxDepth).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'MaxDepth';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional per-source cost ceiling in USD (cannot exceed parent type MaxCostUSD).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'MaxCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Provider-specific JSON configuration payload.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'ConfigurationJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Whether this contributed source is enabled for digest generation.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestTypeSource', @level2type = N'COLUMN', @level2name = N'Enabled';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Monotonically increasing revocation epoch generations used for fail-closed invalidation of Record Digests.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Scope category of this revocation epoch (Global, Entity, Role, App, Source, Subject, Consent, License, Purpose).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch', @level2type = N'COLUMN', @level2name = N'ScopeKind';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Identifier of the scoped subject, role, app, entity, or source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch', @level2type = N'COLUMN', @level2name = N'ScopeKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Current monotonic generation number; advancing invalidates digests bound to older generations.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch', @level2type = N'COLUMN', @level2name = N'Generation';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Reason recorded when this epoch was last advanced.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch', @level2type = N'COLUMN', @level2name = N'LastReason';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when this epoch generation was last advanced.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestEpoch', @level2type = N'COLUMN', @level2name = N'AdvancedAt';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Persistent identity binding one target record, digest type, and audience profile to its managed MJ Doc artifact.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Compact serialized primary key of the target record (paired with EntityID).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'RecordID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 hash of the audience, purpose, exclusions, and security partition isolating separate digest histories.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'ProfileHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Canonical JSON representation of the audience and exclusion profile bound to this document.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'AudienceProfileJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Identifier of the latest published RecordDigest row for this document.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'LatestDigestID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Monotonically increasing build generation counter used for single-flight coalescing and stale-worker fencing.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'CurrentGeneration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of the document identity (Active, Revoked, Archived).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestDocument', @level2type = N'COLUMN', @level2name = N'Status';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Immutable record of a single Record Digest generation attempt, its source/policy hashes, cost, and published MJ Doc version.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Compact serialized primary key of the target record (paired with EntityID).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'RecordID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Monotonic build generation number within the parent RecordDigestDocument.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'Generation';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Published document version number associated with this digest.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'VersionNumber';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Deterministic SHA-256 fingerprint of all collected approved evidence used to skip unchanged synthesis runs.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'SourceHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 fingerprint of the frozen digest type recipe and enabled sources.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'RecipeHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 fingerprint of the effective permission intersection and exclusion policy.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'PolicyHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Frozen JSON map of revocation epoch generations verified at build and checked fail-closed on every read.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'EpochVectorJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'JSON manifest of approved evidence identifiers and source counts collected for this build.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'InputManifestJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'JSON array of unconfirmed namesake or low-confidence candidates held out of the dossier pending disambiguation.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'PendingDisambiguationsJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Folded resumable checkpoint payload recording collection progress and stop boundary.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'CheckpointJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of the digest generation run.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'First bound reached if collection halted early (None, Cost Cap, Time Limit, Depth Limit, Record Limit).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'LimitReason';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Estimated USD cost prior to synthesis.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'EstimatedCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Actual settled USD cost of generating this digest.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'ActualCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Total number of source records examined during collection.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'RecordsExamined';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Number of enabled sources that contributed evidence.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'SourceCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when the build started.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'StartedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when the build reached a terminal state.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'CompletedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Effective knowledge cutoff date represented by this digest version.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'AsOfAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Diagnostic error message if the build failed.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigest', @level2type = N'COLUMN', @level2name = N'ErrorMessage';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Verbatim evidence provenance backing an individual factual claim in a published Record Digest.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'1-based claim number within the digest document.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ClaimNumber';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Display sequence of this citation within the claim.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'Sequence';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Source key that supplied this evidence item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'SourceKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Source family of the supporting evidence.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'SourceKind';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Owning application that contributed the cited evidence.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'OwnerApp';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Compact serialized primary key of the cited source record (paired with SourceEntityID).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'SourceRecordID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'External URL or URI for web or external citations.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'SourceURI';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Stable locator within the evidence item (field path, paragraph anchor, or artifact version ref).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'EvidenceLocator';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 fingerprint of the verbatim evidence excerpt.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'EvidenceFingerprint';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Factual claim statement grounded by this citation.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ClaimText';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Sanitized verbatim evidence excerpt supporting the claim.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ExcerptText';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Publication or event date of the underlying source record or web page.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'SourceDate';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when this evidence was observed during collection.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ObservedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Identity confirmation disposition for the evidence source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'IdentityStatus';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Numeric confidence score between 0 and 1 for identity and source reliability.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ConfidenceScore';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Trust tier assigned to the source.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'TrustTier';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Human-readable label describing the permission rule permitting this derived citation.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'AccessRuleLabel';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional note explaining how conflicting dated sources were reconciled.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestCitation', @level2type = N'COLUMN', @level2name = N'ConflictDisposition';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Caller-specific idempotent request and subscription record enabling safe multi-caller coalescing on active digest builds.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Caller-supplied idempotency key preventing duplicate builds.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest', @level2type = N'COLUMN', @level2name = N'IdempotencyKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum acceptable age in seconds for reusing a recent authorized digest version.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest', @level2type = N'COLUMN', @level2name = N'MaxAgeSeconds';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Whether the caller requested forced source recollection regardless of age.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest', @level2type = N'COLUMN', @level2name = N'ForceRefresh';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of the individual caller subscription.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when this caller request completed or was withdrawn.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordDigestRequest', @level2type = N'COLUMN', @level2name = N'CompletedAt';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Execution mode for the Record Process (InMemory or Queue).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'ExecutionMode';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Hard run-level cost ceiling in USD enforced before admitting work items.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'RunCostCapUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'ISO currency code for the process cost cap (default USD).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'CostCurrency';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Calendar scheduling mode (Cron, LastDay, Evenly Spread Weekly, Evenly Spread Monthly, Evenly Spread Quarterly).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'ScheduleMode';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Fixed deterministic seed used to hash records into list-edit-stable spread slots.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'SpreadSlotSeed';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Missed-run recovery policy applied after downtime (Skip, RunOnce, RunAll).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'RecordProcess', @level2type = N'COLUMN', @level2name = N'MissedRunPolicy';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Distinct durable control intent separating resumable Pause from terminal Cancel (RSP-1).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'ControlIntent';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Monotonic control generation incremented on pause, resume, or cancel to fence stale workers.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'ControlGeneration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Execution mode active for this Process Run (InMemory or Queue).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'ExecutionMode';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Hard USD cost ceiling enforced for this Process Run.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'CostCapUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'USD cost currently reserved by in-flight work items.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'ReservedCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'USD cost settled across completed work items in this run.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'SettledCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Count of items skipped cleanly due to matching SourceHash or watermark.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'UnchangedSkippedCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Count of items held for human or identity disambiguation review.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRun', @level2type = N'COLUMN', @level2name = N'ReviewHoldCount';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Durable per-record logical work item, worker lease, and cost settlement record for queue-backed Process Runs.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Compact serialized primary key of the target record (paired with EntityID).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'RecordID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Deterministic ordering sequence of this item within the run.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'Sequence';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Idempotent logical item key preventing duplicate logical work or double billing across queue retries.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'LogicalItemKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Current durable lifecycle status of this work item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Number of worker delivery attempts made for this item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'AttemptCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Identifier of the worker instance currently holding or completing this item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'WorkerID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Fencing lease token verified on heartbeat renewal and completion.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'LeaseToken';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when the current worker lease expires.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'LeaseExpiresAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Control generation fenced at the time this item was leased.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'FencedGeneration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'USD cost reserved from the run budget for this item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'ReservedCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Final settled USD cost charged by this item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'SettledCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Canonical SourceHash recorded when this item completed or skipped unchanged.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'SourceHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured JSON outcome payload returned by the item processor.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'ResultPayloadJSON';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Error diagnostic captured if this item failed.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'ErrorMessage';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when worker execution began for this item.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'StartedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when this item reached a terminal status.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessRunItem', @level2type = N'COLUMN', @level2name = N'CompletedAt';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Durable calendar occurrence cursor tracking LastDay and deterministic evenly-spread Record Process schedules.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Calendar period identifier (for example 2026-12, 2026-W52, or 2026-Q4).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'PeriodKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'0-based day slot index within the calendar period.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'SlotIndex';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Total number of day slots in the calendar period (handles 28/29/30/31-day months and leap years).', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'SlotCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'IANA timezone name used to evaluate civil calendar boundaries and LastDay.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'Timezone';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Unique occurrence key preventing duplicate period-slot execution across restarts.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'OccurrenceKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of this scheduled slot occurrence.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp for which this occurrence was scheduled.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'ScheduledForAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UTC timestamp when this scheduled occurrence completed.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'CompletedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Number of records assigned to this slot at occurrence evaluation time.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'PlannedRecordCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Number of records actually processed in this slot occurrence.', @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'ProcessScheduleState', @level2type = N'COLUMN', @level2name = N'ProcessedRecordCount';
GO























































/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen for the schema changes above
 * (9 new Record Digests & Process Queue/Schedule entities + RecordProcess & ProcessRun
 * column/CHECK extensions). Unrelated fresh-install regenerations were excluded.
 *   - Entity, ApplicationEntity, and scoped EntityPermission inserts (sensitive digest
 *     tables locked down to zero default UI/Developer/Integration grants)
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL
 *   - EntityField inserts (apply-time MAX(Sequence)+1)
 *   - EntityUniqueKey, EntityIndex, EntityIndexField, EntityFieldValue, EntityRelationship
 *   - Base views, spCreate/spUpdate/spDelete procedures, __mj_UpdatedAt triggers, and FK indexes
 * Do NOT edit by hand — if the hand-written DDL above changes, re-run CodeGen and replace
 * this entire generated section.
 * ===================================================================================== */

/* SQL generated to create new entity MJ: Process Run Items */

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
         '4d0841b0-3387-421c-b236-aba07cf71474',
         'MJ: Process Run Items',
         'Process Run Items',
         'Durable per-record logical work item, worker lease, and cost settlement record for queue-backed Process Runs.',
         NULL,
         'ProcessRunItem',
         'vwProcessRunItems',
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

/* SQL generated to add entity MJ: Process Run Items to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '4d0841b0-3387-421c-b236-aba07cf71474', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Process Run Items for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Process Run Items for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Process Run Items for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Types */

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
         'd734f874-b381-47fa-9f8c-8f350f67f303',
         'MJ: Record Digest Types',
         'Record Digest Types',
         'Reusable recipe defining how to synthesize a dated, cited Record Digest for a target entity and purpose.',
         NULL,
         'RecordDigestType',
         'vwRecordDigestTypes',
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

/* SQL generated to add entity MJ: Record Digest Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'd734f874-b381-47fa-9f8c-8f350f67f303', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Process Schedule States */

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
         '03eb8d5c-ccf8-4d63-9e6b-754225dde817',
         'MJ: Process Schedule States',
         'Process Schedule States',
         'Durable calendar occurrence cursor tracking LastDay and deterministic evenly-spread Record Process schedules.',
         NULL,
         'ProcessScheduleState',
         'vwProcessScheduleStates',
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

/* SQL generated to add entity MJ: Process Schedule States to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '03eb8d5c-ccf8-4d63-9e6b-754225dde817', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Process Schedule States for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Process Schedule States for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Process Schedule States for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Type Sources */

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
         'bafad614-b8ff-41b9-bbbd-cd819d204479',
         'MJ: Record Digest Type Sources',
         'Record Digest Type Sources',
         'Explicitly allowlisted evidence source contributed by MJ Core or an OpenApp to a Record Digest Type.',
         NULL,
         'RecordDigestTypeSource',
         'vwRecordDigestTypeSources',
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

/* SQL generated to add entity MJ: Record Digest Type Sources to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'bafad614-b8ff-41b9-bbbd-cd819d204479', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Epoches */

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
         '07e4c260-3592-4e14-9293-d0d22bf22620',
         'MJ: Record Digest Epoches',
         'Record Digest Epoches',
         'Monotonically increasing revocation epoch generations used for fail-closed invalidation of Record Digests.',
         NULL,
         'RecordDigestEpoch',
         'vwRecordDigestEpoches',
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

/* SQL generated to add entity MJ: Record Digest Epoches to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '07e4c260-3592-4e14-9293-d0d22bf22620', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Epoches for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Epoches for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Epoches for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Documents */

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
         '8ad0cea3-eed4-46c6-804b-f0371c36fedb',
         'MJ: Record Digest Documents',
         'Record Digest Documents',
         'Persistent identity binding one target record, digest type, and audience profile to its managed MJ Doc artifact.',
         NULL,
         'RecordDigestDocument',
         'vwRecordDigestDocuments',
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

/* SQL generated to add entity MJ: Record Digest Documents to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '8ad0cea3-eed4-46c6-804b-f0371c36fedb', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Documents for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Documents for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Documents for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digests */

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
         '09d47ab2-d5de-4db5-83b4-a89497635a85',
         'MJ: Record Digests',
         'Record Digests',
         'Immutable record of a single Record Digest generation attempt, its source/policy hashes, cost, and published MJ Doc version.',
         NULL,
         'RecordDigest',
         'vwRecordDigests',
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

/* SQL generated to add entity MJ: Record Digests to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '09d47ab2-d5de-4db5-83b4-a89497635a85', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digests for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digests for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digests for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Citations */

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
         '91ed37af-1573-4054-9bd8-0f04538cf92e',
         'MJ: Record Digest Citations',
         'Record Digest Citations',
         'Verbatim evidence provenance backing an individual factual claim in a published Record Digest.',
         NULL,
         'RecordDigestCitation',
         'vwRecordDigestCitations',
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

/* SQL generated to add entity MJ: Record Digest Citations to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '91ed37af-1573-4054-9bd8-0f04538cf92e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Citations for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Citations for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Citations for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Record Digest Requests */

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
         '4e898b67-6db6-4f44-a4dc-b77c5d3fd090',
         'MJ: Record Digest Requests',
         'Record Digest Requests',
         'Caller-specific idempotent request and subscription record enabling safe multi-caller coalescing on active digest builds.',
         NULL,
         'RecordDigestRequest',
         'vwRecordDigestRequests',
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

/* SQL generated to add entity MJ: Record Digest Requests to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '4e898b67-6db6-4f44-a4dc-b77c5d3fd090', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Record Digest Requests for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Requests for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Record Digest Requests for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 0, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
UPDATE [${flyway:defaultSchema}].[RecordDigestCitation] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ADD CONSTRAINT [DF___mj_RecordDigestCitation___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
UPDATE [${flyway:defaultSchema}].[RecordDigestCitation] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestCitation] ADD CONSTRAINT [DF___mj_RecordDigestCitation___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
UPDATE [${flyway:defaultSchema}].[ProcessScheduleState] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ADD CONSTRAINT [DF___mj_ProcessScheduleState___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
UPDATE [${flyway:defaultSchema}].[ProcessScheduleState] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
ALTER TABLE [${flyway:defaultSchema}].[ProcessScheduleState] ADD CONSTRAINT [DF___mj_ProcessScheduleState___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
UPDATE [${flyway:defaultSchema}].[RecordDigestType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ADD CONSTRAINT [DF___mj_RecordDigestType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
UPDATE [${flyway:defaultSchema}].[RecordDigestType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestType] ADD CONSTRAINT [DF___mj_RecordDigestType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */
UPDATE [${flyway:defaultSchema}].[RecordDigest] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ADD CONSTRAINT [DF___mj_RecordDigest___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */
UPDATE [${flyway:defaultSchema}].[RecordDigest] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigest] ADD CONSTRAINT [DF___mj_RecordDigest___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
UPDATE [${flyway:defaultSchema}].[ProcessRunItem] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ADD CONSTRAINT [DF___mj_ProcessRunItem___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
UPDATE [${flyway:defaultSchema}].[ProcessRunItem] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
ALTER TABLE [${flyway:defaultSchema}].[ProcessRunItem] ADD CONSTRAINT [DF___mj_ProcessRunItem___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
UPDATE [${flyway:defaultSchema}].[RecordDigestRequest] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ADD CONSTRAINT [DF___mj_RecordDigestRequest___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
UPDATE [${flyway:defaultSchema}].[RecordDigestRequest] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestRequest] ADD CONSTRAINT [DF___mj_RecordDigestRequest___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
UPDATE [${flyway:defaultSchema}].[RecordDigestTypeSource] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ADD CONSTRAINT [DF___mj_RecordDigestTypeSource___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
UPDATE [${flyway:defaultSchema}].[RecordDigestTypeSource] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestTypeSource] ADD CONSTRAINT [DF___mj_RecordDigestTypeSource___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
UPDATE [${flyway:defaultSchema}].[RecordDigestEpoch] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ADD CONSTRAINT [DF___mj_RecordDigestEpoch___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
UPDATE [${flyway:defaultSchema}].[RecordDigestEpoch] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestEpoch] ADD CONSTRAINT [DF___mj_RecordDigestEpoch___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
UPDATE [${flyway:defaultSchema}].[RecordDigestDocument] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ADD CONSTRAINT [DF___mj_RecordDigestDocument___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
UPDATE [${flyway:defaultSchema}].[RecordDigestDocument] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
ALTER TABLE [${flyway:defaultSchema}].[RecordDigestDocument] ADD CONSTRAINT [DF___mj_RecordDigestDocument___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 188 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3d57bab7-1e01-4519-b099-9a8ee2cef29d' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ID')) BEGIN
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
            '3d57bab7-1e01-4519-b099-9a8ee2cef29d',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '19962717-cb85-4897-bad5-782680d427a5' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'RecordDigestID')) BEGIN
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
            '19962717-cb85-4897-bad5-782680d427a5',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'RecordDigestID',
            'Record Digest ID',
            NULL,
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
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '29a913bb-6f91-4e00-bb72-b7ab5dcae4aa' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ClaimNumber')) BEGIN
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
            '29a913bb-6f91-4e00-bb72-b7ab5dcae4aa',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ClaimNumber',
            'Claim Number',
            '1-based claim number within the digest document.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3c07ffa1-b410-4f11-a941-32d685a2bf40' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'Sequence')) BEGIN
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
            '3c07ffa1-b410-4f11-a941-32d685a2bf40',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'Sequence',
            'Sequence',
            'Display sequence of this citation within the claim.',
            'int',
            4,
            10,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '677bee71-6c0d-452f-8e4c-1d3c76696627' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceKey')) BEGIN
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
            '677bee71-6c0d-452f-8e4c-1d3c76696627',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceKey',
            'Source Key',
            'Source key that supplied this evidence item.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a5657ec4-6a0d-49bd-ae61-27afa37f7408' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceKind')) BEGIN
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
            'a5657ec4-6a0d-49bd-ae61-27afa37f7408',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceKind',
            'Source Kind',
            'Source family of the supporting evidence.',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f455cb6d-2ff2-4bcf-a164-76f8146456ea' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'OwnerApp')) BEGIN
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
            'f455cb6d-2ff2-4bcf-a164-76f8146456ea',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'OwnerApp',
            'Owner App',
            'Owning application that contributed the cited evidence.',
            'nvarchar',
            300,
            0,
            0,
            0,
            'MJ Core',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb90d6fc-b0de-4426-a135-2f10dba26eca' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceEntityID')) BEGIN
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
            'fb90d6fc-b0de-4426-a135-2f10dba26eca',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceEntityID',
            'Source Entity ID',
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a066ce25-0e95-4820-91f7-57afc7b0474f' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceRecordID')) BEGIN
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
            'a066ce25-0e95-4820-91f7-57afc7b0474f',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceRecordID',
            'Source Record ID',
            'Compact serialized primary key of the cited source record (paired with SourceEntityID).',
            'nvarchar',
            900,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a761de2c-0a5a-4fef-9df6-cb1250fb6219' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceURI')) BEGIN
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
            'a761de2c-0a5a-4fef-9df6-cb1250fb6219',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceURI',
            'Source URI',
            'External URL or URI for web or external citations.',
            'nvarchar',
            4000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7b506158-383f-480a-ac58-c61278c49386' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'EvidenceLocator')) BEGIN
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
            '7b506158-383f-480a-ac58-c61278c49386',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'EvidenceLocator',
            'Evidence Locator',
            'Stable locator within the evidence item (field path, paragraph anchor, or artifact version ref).',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bb6a2c55-61c0-4eb1-a18b-6a2cc19b7905' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'EvidenceFingerprint')) BEGIN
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
            'bb6a2c55-61c0-4eb1-a18b-6a2cc19b7905',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'EvidenceFingerprint',
            'Evidence Fingerprint',
            'SHA-256 fingerprint of the verbatim evidence excerpt.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '137795b9-972d-4a4d-afa1-3400a4654523' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ClaimText')) BEGIN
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
            '137795b9-972d-4a4d-afa1-3400a4654523',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ClaimText',
            'Claim Text',
            'Factual claim statement grounded by this citation.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '02fba06c-ade0-4605-9f84-19af75369cdd' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ExcerptText')) BEGIN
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
            '02fba06c-ade0-4605-9f84-19af75369cdd',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ExcerptText',
            'Excerpt Text',
            'Sanitized verbatim evidence excerpt supporting the claim.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '35586fa5-a308-4770-b7c6-a81e022dfe76' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'SourceDate')) BEGIN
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
            '35586fa5-a308-4770-b7c6-a81e022dfe76',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'SourceDate',
            'Source Date',
            'Publication or event date of the underlying source record or web page.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f6ab1551-5e93-4c54-affd-088e839f811d' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ObservedAt')) BEGIN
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
            'f6ab1551-5e93-4c54-affd-088e839f811d',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ObservedAt',
            'Observed At',
            'UTC timestamp when this evidence was observed during collection.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f25923bf-34e4-4375-adeb-2e4043261c14' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'IdentityStatus')) BEGIN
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
            'f25923bf-34e4-4375-adeb-2e4043261c14',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'IdentityStatus',
            'Identity Status',
            'Identity confirmation disposition for the evidence source.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Confirmed',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8464cac2-5805-4444-a337-ebba95652ca8' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ConfidenceScore')) BEGIN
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
            '8464cac2-5805-4444-a337-ebba95652ca8',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ConfidenceScore',
            'Confidence Score',
            'Numeric confidence score between 0 and 1 for identity and source reliability.',
            'decimal',
            5,
            5,
            4,
            0,
            '(1.0000)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3e576408-c73a-489a-8316-aa55f0d6ed92' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'TrustTier')) BEGIN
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
            '3e576408-c73a-489a-8316-aa55f0d6ed92',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'TrustTier',
            'Trust Tier',
            'Trust tier assigned to the source.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'High',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1603fc1b-88ea-436f-8c6b-79468e1cc730' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'AccessRuleLabel')) BEGIN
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
            '1603fc1b-88ea-436f-8c6b-79468e1cc730',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'AccessRuleLabel',
            'Access Rule Label',
            'Human-readable label describing the permission rule permitting this derived citation.',
            'nvarchar',
            510,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f7e9a86f-514a-4278-a945-9fe8d030b13d' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = 'ConflictDisposition')) BEGIN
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
            'f7e9a86f-514a-4278-a945-9fe8d030b13d',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
            'ConflictDisposition',
            'Conflict Disposition',
            'Optional note explaining how conflicting dated sources were reconciled.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'edf70efc-b30b-4491-a74e-1528b96b96d7' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = '__mj_CreatedAt')) BEGIN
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
            'edf70efc-b30b-4491-a74e-1528b96b96d7',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eb69f354-bc25-4d6d-b9e9-50d63247adfc' OR (EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'eb69f354-bc25-4d6d-b9e9-50d63247adfc',
            '91ED37AF-1573-4054-9BD8-0F04538CF92E', -- Entity: MJ: Record Digest Citations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '41d84b65-ccd8-4a40-b8cf-eb6002f31791' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'ID')) BEGIN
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
            '41d84b65-ccd8-4a40-b8cf-eb6002f31791',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '193fe93d-0b4b-4b27-9ad9-ac3ecae71f5e' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'RecordProcessID')) BEGIN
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
            '193fe93d-0b4b-4b27-9ad9-ac3ecae71f5e',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'RecordProcessID',
            'Record Process ID',
            NULL,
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
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7a7f6b32-d43d-43fb-8a31-084f7c9e9089' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'PeriodKey')) BEGIN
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
            '7a7f6b32-d43d-43fb-8a31-084f7c9e9089',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'PeriodKey',
            'Period Key',
            'Calendar period identifier (for example 2026-12, 2026-W52, or 2026-Q4).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bc239341-0695-40de-93c7-6d22bdb90435' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'SlotIndex')) BEGIN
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
            'bc239341-0695-40de-93c7-6d22bdb90435',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'SlotIndex',
            'Slot Index',
            '0-based day slot index within the calendar period.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '230e0f07-ae16-478f-827b-0d59e0727abd' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'SlotCount')) BEGIN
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
            '230e0f07-ae16-478f-827b-0d59e0727abd',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'SlotCount',
            'Slot Count',
            'Total number of day slots in the calendar period (handles 28/29/30/31-day months and leap years).',
            'int',
            4,
            10,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '84b5a4db-ff03-4a57-9487-517f27f92774' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'Timezone')) BEGIN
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
            '84b5a4db-ff03-4a57-9487-517f27f92774',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'Timezone',
            'Timezone',
            'IANA timezone name used to evaluate civil calendar boundaries and LastDay.',
            'nvarchar',
            200,
            0,
            0,
            0,
            'UTC',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c6591a91-e6fc-4747-89f7-4dbdbcad97af' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'OccurrenceKey')) BEGIN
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
            'c6591a91-e6fc-4747-89f7-4dbdbcad97af',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'OccurrenceKey',
            'Occurrence Key',
            'Unique occurrence key preventing duplicate period-slot execution across restarts.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '01874b70-2587-4296-bbc7-51c2d6a7c869' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'ProcessRunID')) BEGIN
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
            '01874b70-2587-4296-bbc7-51c2d6a7c869',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'ProcessRunID',
            'Process Run ID',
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
            '9989A9A4-5546-4552-A765-B27EE399BFEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '29617860-e42c-4132-ba4d-2e0173450ed3' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'Status')) BEGIN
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
            '29617860-e42c-4132-ba4d-2e0173450ed3',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'Status',
            'Status',
            'Lifecycle status of this scheduled slot occurrence.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Scheduled',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1d532633-f02b-4ef1-8e5e-d71b895e6a22' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'ScheduledForAt')) BEGIN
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
            '1d532633-f02b-4ef1-8e5e-d71b895e6a22',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'ScheduledForAt',
            'Scheduled For At',
            'UTC timestamp for which this occurrence was scheduled.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd21ab5db-bd9e-41b9-9552-571671c92157' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'CompletedAt')) BEGIN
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
            'd21ab5db-bd9e-41b9-9552-571671c92157',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'CompletedAt',
            'Completed At',
            'UTC timestamp when this scheduled occurrence completed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '11a4a94c-30af-4abf-898f-878211a2e57b' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'PlannedRecordCount')) BEGIN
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
            '11a4a94c-30af-4abf-898f-878211a2e57b',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'PlannedRecordCount',
            'Planned Record Count',
            'Number of records assigned to this slot at occurrence evaluation time.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6b273491-915c-4730-aa86-668580f77f36' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = 'ProcessedRecordCount')) BEGIN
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
            '6b273491-915c-4730-aa86-668580f77f36',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
            'ProcessedRecordCount',
            'Processed Record Count',
            'Number of records actually processed in this slot occurrence.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '56a397c0-134b-46d4-ba8e-3990a0bc408b' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = '__mj_CreatedAt')) BEGIN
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
            '56a397c0-134b-46d4-ba8e-3990a0bc408b',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1c38df9a-1a80-4ea5-9abc-d79a0450d35e' OR (EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '1c38df9a-1a80-4ea5-9abc-d79a0450d35e',
            '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', -- Entity: MJ: Process Schedule States
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '66a62722-8172-473d-bc59-0570d0ea8b6a' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'ID')) BEGIN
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
            '66a62722-8172-473d-bc59-0570d0ea8b6a',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cc34abb4-787a-4f9f-8334-c7e8cc14e647' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'EntityID')) BEGIN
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
            'cc34abb4-787a-4f9f-8334-c7e8cc14e647',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'EntityID',
            'Entity ID',
            NULL,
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eebbbc83-e195-43db-965a-b5d3846f6773' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'TypeKey')) BEGIN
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
            'eebbbc83-e195-43db-965a-b5d3846f6773',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'TypeKey',
            'Type Key',
            'Stable unique key identifying this digest type within its target entity (for example common.person.professional).',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '66891346-5844-4c87-87f2-f5cf5790bb97' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Name')) BEGIN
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
            '66891346-5844-4c87-87f2-f5cf5790bb97',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Name',
            'Name',
            'Display name for this Record Digest type.',
            'nvarchar',
            510,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0b0cb4a-abe5-4554-ac7a-3d88ec8e7996' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Description')) BEGIN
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
            'a0b0cb4a-abe5-4554-ac7a-3d88ec8e7996',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Description',
            'Description',
            'Optional administrative description of this digest type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4731eb39-a2e2-46f9-b9e2-6f034f6a2dd9' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Purpose')) BEGIN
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
            '4731eb39-a2e2-46f9-b9e2-6f034f6a2dd9',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Purpose',
            'Purpose',
            'Intended purpose governing evidence selection, conflict resolution, and audience suitability.',
            'nvarchar',
            2000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e377b6b4-0838-47c6-80b2-3c19ca648c57' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Instructions')) BEGIN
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
            'e377b6b4-0838-47c6-80b2-3c19ca648c57',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Instructions',
            'Instructions',
            'Synthesis instructions provided to the digest writer.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5edccda3-5918-42f4-bf04-e0e55d82c10f' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'TargetWords')) BEGIN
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
            '5edccda3-5918-42f4-bf04-e0e55d82c10f',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'TargetWords',
            'Target Words',
            'Target length of the synthesized digest document in words.',
            'int',
            4,
            10,
            0,
            0,
            '(500)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '862f4706-7ff0-4fed-b3f2-114028909ee6' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'AgentID')) BEGIN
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
            '862f4706-7ff0-4fed-b3f2-114028909ee6',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'AgentID',
            'Agent ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1f8dc812-5ffb-4e30-9dac-b0b842e1581b' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'PromptID')) BEGIN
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
            '1f8dc812-5ffb-4e30-9dac-b0b842e1581b',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'PromptID',
            'Prompt ID',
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
            '73AD0238-8B56-EF11-991A-6045BDEBA539',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b8c86120-f538-4022-8365-940a8c2d7ae6' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'RunAsUserID')) BEGIN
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
            'b8c86120-f538-4022-8365-940a8c2d7ae6',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'RunAsUserID',
            'Run As User ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7f4787cb-a04e-4d46-bc6b-9216467b2587' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'ReaderRoleID')) BEGIN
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
            '7f4787cb-a04e-4d46-bc6b-9216467b2587',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'ReaderRoleID',
            'Reader Role ID',
            NULL,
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
            'DA238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a830caab-b0fd-47c7-b6cc-58ced22c0fe8' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'BuilderRoleID')) BEGIN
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
            'a830caab-b0fd-47c7-b6cc-58ced22c0fe8',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'BuilderRoleID',
            'Builder Role ID',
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
            'DA238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ca9ee60f-bf6f-46c4-b451-a151adfe2edb' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'OwnerApp')) BEGIN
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
            'ca9ee60f-bf6f-46c4-b451-a151adfe2edb',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'OwnerApp',
            'Owner App',
            'Owning application or OpenApp package that installed this digest type.',
            'nvarchar',
            300,
            0,
            0,
            0,
            'MJ Core',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5d9dd56e-f21b-4238-ba49-3e7051fb098e' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'MaxCostUSD')) BEGIN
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
            '5d9dd56e-f21b-4238-ba49-3e7051fb098e',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'MaxCostUSD',
            'Max Cost USD',
            'Maximum authorized USD cost ceiling for building one digest instance.',
            'decimal',
            9,
            18,
            6,
            0,
            '(0.350000)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b721eca5-4cce-4300-a91a-dc26c32bb56e' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'MaxDurationSeconds')) BEGIN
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
            'b721eca5-4cce-4300-a91a-dc26c32bb56e',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'MaxDurationSeconds',
            'Max Duration Seconds',
            'Maximum wall-clock duration in seconds before evidence collection halts.',
            'int',
            4,
            10,
            0,
            0,
            '(60)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9793d7af-907e-447e-9516-ea39d664c77e' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'MaxDepth')) BEGIN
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
            '9793d7af-907e-447e-9516-ea39d664c77e',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'MaxDepth',
            'Max Depth',
            'Maximum relationship traversal depth permitted during evidence collection.',
            'int',
            4,
            10,
            0,
            0,
            '(2)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f9a855ae-58de-4da8-a92a-cb4f73bdd774' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'MaxRecords')) BEGIN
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
            'f9a855ae-58de-4da8-a92a-cb4f73bdd774',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'MaxRecords',
            'Max Records',
            'Maximum total related records examined per digest build.',
            'int',
            4,
            10,
            0,
            0,
            '(50)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f5cf793a-2424-494b-a01a-c086abcb8bdd' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'IdentityMatchThreshold')) BEGIN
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
            'f5cf793a-2424-494b-a01a-c086abcb8bdd',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'IdentityMatchThreshold',
            'Identity Match Threshold',
            'Minimum identity match confidence required (default 0.85) before external or semantic evidence enters the digest.',
            'decimal',
            5,
            5,
            4,
            0,
            '(0.8500)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a4c22fba-82f0-4eef-b041-af13fc11a368' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'AllowPartialResults')) BEGIN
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
            'a4c22fba-82f0-4eef-b041-af13fc11a368',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'AllowPartialResults',
            'Allow Partial Results',
            'Whether a run that hits a cost, time, depth, or record limit may publish a clearly labeled partial digest.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '03b5992b-466b-4353-bee7-290c5b75da20' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'PolicyJSON')) BEGIN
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
            '03b5992b-466b-4353-bee7-290c5b75da20',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'PolicyJSON',
            'Policy JSON',
            'Optional JSON policy configuration (exclusions, audience projections, field redaction rules).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b14d3c1f-73e0-4467-8ca1-66f91ce7d10f' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Revision')) BEGIN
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
            'b14d3c1f-73e0-4467-8ca1-66f91ce7d10f',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Revision',
            'Revision',
            'Monotonically increasing revision number of this digest type recipe.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '153e6a42-a479-4d73-8a74-357737380056' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = 'Status')) BEGIN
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
            '153e6a42-a479-4d73-8a74-357737380056',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
            'Status',
            'Status',
            'Lifecycle status of the digest type (Draft, Active, Archived).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Draft',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e3b4341a-57a1-4c6d-9850-5ff62fbdebfc' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = '__mj_CreatedAt')) BEGIN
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
            'e3b4341a-57a1-4c6d-9850-5ff62fbdebfc',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3049fccd-acff-4f9c-a825-f58ca8ac4887' OR (EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '3049fccd-acff-4f9c-a825-f58ca8ac4887',
            'D734F874-B381-47FA-9F8C-8F350F67F303', -- Entity: MJ: Record Digest Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a4229b8c-ff9f-4cfc-a5f4-d0709c94e939' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'ID')) BEGIN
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
            'a4229b8c-ff9f-4cfc-a5f4-d0709c94e939',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5cedd14b-9222-40c8-8815-68a680df7167' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'DocumentID')) BEGIN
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
            '5cedd14b-9222-40c8-8815-68a680df7167',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'DocumentID',
            'Document ID',
            NULL,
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
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '65f2896f-092a-4bbe-9c49-5d46f3450610' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'RecordDigestTypeID')) BEGIN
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
            '65f2896f-092a-4bbe-9c49-5d46f3450610',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'RecordDigestTypeID',
            'Record Digest Type ID',
            NULL,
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
            'D734F874-B381-47FA-9F8C-8F350F67F303',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '06425bf8-fa19-4372-9db4-50dd99a952e2' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'EntityID')) BEGIN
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
            '06425bf8-fa19-4372-9db4-50dd99a952e2',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'EntityID',
            'Entity ID',
            NULL,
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '47da5e9a-21b0-443f-9e9e-db17c0216ead' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'RecordID')) BEGIN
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
            '47da5e9a-21b0-443f-9e9e-db17c0216ead',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'RecordID',
            'Record ID',
            'Compact serialized primary key of the target record (paired with EntityID).',
            'nvarchar',
            900,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c909d743-f4b6-49d1-b254-8be90cfa260a' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'Generation')) BEGIN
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
            'c909d743-f4b6-49d1-b254-8be90cfa260a',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'Generation',
            'Generation',
            'Monotonic build generation number within the parent RecordDigestDocument.',
            'bigint',
            8,
            19,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd0eefd75-f332-4249-981a-5afedd40cfeb' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'VersionNumber')) BEGIN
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
            'd0eefd75-f332-4249-981a-5afedd40cfeb',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'VersionNumber',
            'Version Number',
            'Published document version number associated with this digest.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '01b7c05e-f8f8-4476-af3a-1be746adef59' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'RequestedByUserID')) BEGIN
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
            '01b7c05e-f8f8-4476-af3a-1be746adef59',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'RequestedByUserID',
            'Requested By User ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '40b1df15-d9e8-4b74-bfd0-7e75167142d4' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'BuiltAsUserID')) BEGIN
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
            '40b1df15-d9e8-4b74-bfd0-7e75167142d4',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'BuiltAsUserID',
            'Built As User ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '738ebd4f-8352-4df4-a7e3-1e97b64bbb68' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'ProcessRunID')) BEGIN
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
            '738ebd4f-8352-4df4-a7e3-1e97b64bbb68',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'ProcessRunID',
            'Process Run ID',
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
            '9989A9A4-5546-4552-A765-B27EE399BFEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c32b85cf-561a-4f87-8a1e-8eaf5d2baa74' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'AgentRunID')) BEGIN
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
            'c32b85cf-561a-4f87-8a1e-8eaf5d2baa74',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'AgentRunID',
            'Agent Run ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4afdba59-0e69-4de6-9bec-6e2a1472b9bd' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'ArtifactVersionID')) BEGIN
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
            '4afdba59-0e69-4de6-9bec-6e2a1472b9bd',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'ArtifactVersionID',
            'Artifact Version ID',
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
            'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ae120443-abb1-4ce5-9964-c2b0519a632a' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'SourceHash')) BEGIN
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
            'ae120443-abb1-4ce5-9964-c2b0519a632a',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'SourceHash',
            'Source Hash',
            'Deterministic SHA-256 fingerprint of all collected approved evidence used to skip unchanged synthesis runs.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '71bed3ae-6cdd-482b-bf7f-eb52619841e4' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'RecipeHash')) BEGIN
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
            '71bed3ae-6cdd-482b-bf7f-eb52619841e4',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'RecipeHash',
            'Recipe Hash',
            'SHA-256 fingerprint of the frozen digest type recipe and enabled sources.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5c7cc24d-b586-4aa8-bf80-72d62007066a' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'PolicyHash')) BEGIN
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
            '5c7cc24d-b586-4aa8-bf80-72d62007066a',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'PolicyHash',
            'Policy Hash',
            'SHA-256 fingerprint of the effective permission intersection and exclusion policy.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '89246c1c-95ef-4a05-9b6a-637989cbfbc4' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'EpochVectorJSON')) BEGIN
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
            '89246c1c-95ef-4a05-9b6a-637989cbfbc4',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'EpochVectorJSON',
            'Epoch Vector JSON',
            'Frozen JSON map of revocation epoch generations verified at build and checked fail-closed on every read.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b8ef82e-a1c2-44ec-9e72-20876d60422c' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'InputManifestJSON')) BEGIN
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
            '1b8ef82e-a1c2-44ec-9e72-20876d60422c',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'InputManifestJSON',
            'Input Manifest JSON',
            'JSON manifest of approved evidence identifiers and source counts collected for this build.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '273004a8-6bd8-4e86-95eb-a4ec3552f76a' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'PendingDisambiguationsJSON')) BEGIN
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
            '273004a8-6bd8-4e86-95eb-a4ec3552f76a',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'PendingDisambiguationsJSON',
            'Pending Disambiguations JSON',
            'JSON array of unconfirmed namesake or low-confidence candidates held out of the dossier pending disambiguation.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4c0f3d10-f96b-4cc1-9679-fcf5d6b9cd0c' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'CheckpointJSON')) BEGIN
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
            '4c0f3d10-f96b-4cc1-9679-fcf5d6b9cd0c',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'CheckpointJSON',
            'Checkpoint JSON',
            'Folded resumable checkpoint payload recording collection progress and stop boundary.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0d63ff0d-7290-42ce-9c0f-1a0eae09bc9a' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'Status')) BEGIN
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
            '0d63ff0d-7290-42ce-9c0f-1a0eae09bc9a',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'Status',
            'Status',
            'Lifecycle status of the digest generation run.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Queued',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6fb87ba3-d1d5-410f-8556-714d50891a16' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'LimitReason')) BEGIN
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
            '6fb87ba3-d1d5-410f-8556-714d50891a16',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'LimitReason',
            'Limit Reason',
            'First bound reached if collection halted early (None, Cost Cap, Time Limit, Depth Limit, Record Limit).',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dfa57d7e-c5c1-48c2-8299-ce30ef10283f' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'EstimatedCostUSD')) BEGIN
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
            'dfa57d7e-c5c1-48c2-8299-ce30ef10283f',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'EstimatedCostUSD',
            'Estimated Cost USD',
            'Estimated USD cost prior to synthesis.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '41cdbce2-cd97-410c-9e1d-f671199de54e' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'ActualCostUSD')) BEGIN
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
            '41cdbce2-cd97-410c-9e1d-f671199de54e',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'ActualCostUSD',
            'Actual Cost USD',
            'Actual settled USD cost of generating this digest.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f59c8dac-37b2-4fac-842b-32daeb396384' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'RecordsExamined')) BEGIN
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
            'f59c8dac-37b2-4fac-842b-32daeb396384',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'RecordsExamined',
            'Records Examined',
            'Total number of source records examined during collection.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c5de67b9-8d56-439a-86ac-fe5581c7eecf' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'SourceCount')) BEGIN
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
            'c5de67b9-8d56-439a-86ac-fe5581c7eecf',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'SourceCount',
            'Source Count',
            'Number of enabled sources that contributed evidence.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8eef0a22-f1eb-4ea8-837e-0a8362125f9b' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'StartedAt')) BEGIN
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
            '8eef0a22-f1eb-4ea8-837e-0a8362125f9b',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'StartedAt',
            'Started At',
            'UTC timestamp when the build started.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '803f37ff-ec31-4bfa-8da0-b06525ef305b' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'CompletedAt')) BEGIN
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
            '803f37ff-ec31-4bfa-8da0-b06525ef305b',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'CompletedAt',
            'Completed At',
            'UTC timestamp when the build reached a terminal state.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dcf587ec-0012-48ba-9074-04dff9f420b1' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'AsOfAt')) BEGIN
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
            'dcf587ec-0012-48ba-9074-04dff9f420b1',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'AsOfAt',
            'As Of At',
            'Effective knowledge cutoff date represented by this digest version.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7152c98c-07fa-420a-a0bf-e7fd64683fa6' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = 'ErrorMessage')) BEGIN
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
            '7152c98c-07fa-420a-a0bf-e7fd64683fa6',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
            'ErrorMessage',
            'Error Message',
            'Diagnostic error message if the build failed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a47228b7-1aad-4851-bcaf-bb0e80253f79' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = '__mj_CreatedAt')) BEGIN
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
            'a47228b7-1aad-4851-bcaf-bb0e80253f79',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '658112e8-3e54-486e-ace6-10430b7e836b' OR (EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '658112e8-3e54-486e-ace6-10430b7e836b',
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85', -- Entity: MJ: Record Digests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '94fea863-2583-477e-82c1-8f63780c4f3c' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'ID')) BEGIN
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
            '94fea863-2583-477e-82c1-8f63780c4f3c',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6a3ca5d8-2b7b-4e1f-be85-d65b5c637f15' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'ProcessRunID')) BEGIN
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
            '6a3ca5d8-2b7b-4e1f-be85-d65b5c637f15',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'ProcessRunID',
            'Process Run ID',
            NULL,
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
            '9989A9A4-5546-4552-A765-B27EE399BFEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e18ba1fd-cf83-4ea9-a0f7-78d3278a6c0e' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'EntityID')) BEGIN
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
            'e18ba1fd-cf83-4ea9-a0f7-78d3278a6c0e',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'EntityID',
            'Entity ID',
            NULL,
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4acd28d7-3a7a-4713-b4b5-b313daf8e978' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'RecordID')) BEGIN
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
            '4acd28d7-3a7a-4713-b4b5-b313daf8e978',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'RecordID',
            'Record ID',
            'Compact serialized primary key of the target record (paired with EntityID).',
            'nvarchar',
            900,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2538c6dd-0479-4a7b-97ce-b5119a57bad4' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'Sequence')) BEGIN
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
            '2538c6dd-0479-4a7b-97ce-b5119a57bad4',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'Sequence',
            'Sequence',
            'Deterministic ordering sequence of this item within the run.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2d170cef-0b71-4607-b5e7-f7a73398a4d6' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'LogicalItemKey')) BEGIN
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
            '2d170cef-0b71-4607-b5e7-f7a73398a4d6',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'LogicalItemKey',
            'Logical Item Key',
            'Idempotent logical item key preventing duplicate logical work or double billing across queue retries.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ff03928d-9fed-4f06-a605-a1fef16a5e2a' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'Status')) BEGIN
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
            'ff03928d-9fed-4f06-a605-a1fef16a5e2a',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'Status',
            'Status',
            'Current durable lifecycle status of this work item.',
            'nvarchar',
            50,
            0,
            0,
            0,
            'Queued',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '07d15660-b2d6-40a9-a885-95cf1d838715' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'AttemptCount')) BEGIN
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
            '07d15660-b2d6-40a9-a885-95cf1d838715',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'AttemptCount',
            'Attempt Count',
            'Number of worker delivery attempts made for this item.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5ca52388-5833-4540-8fa5-27e5072ebee7' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'WorkerID')) BEGIN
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
            '5ca52388-5833-4540-8fa5-27e5072ebee7',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'WorkerID',
            'Worker ID',
            'Identifier of the worker instance currently holding or completing this item.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b441351b-413a-46f1-b625-057c13e911e1' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'LeaseToken')) BEGIN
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
            'b441351b-413a-46f1-b625-057c13e911e1',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'LeaseToken',
            'Lease Token',
            'Fencing lease token verified on heartbeat renewal and completion.',
            'nvarchar',
            256,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5b2aae26-0f44-49ee-a9b7-41354ab247ce' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'LeaseExpiresAt')) BEGIN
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
            '5b2aae26-0f44-49ee-a9b7-41354ab247ce',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'LeaseExpiresAt',
            'Lease Expires At',
            'UTC timestamp when the current worker lease expires.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be7e88eb-3e50-4559-a62b-60147d8aeeb7' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'FencedGeneration')) BEGIN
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
            'be7e88eb-3e50-4559-a62b-60147d8aeeb7',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'FencedGeneration',
            'Fenced Generation',
            'Control generation fenced at the time this item was leased.',
            'bigint',
            8,
            19,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b618c185-0035-447c-8808-f148cf350e1b' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'ReservedCostUSD')) BEGIN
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
            'b618c185-0035-447c-8808-f148cf350e1b',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'ReservedCostUSD',
            'Reserved Cost USD',
            'USD cost reserved from the run budget for this item.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8b2d709d-82da-4970-bddb-58e9af78ae99' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'SettledCostUSD')) BEGIN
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
            '8b2d709d-82da-4970-bddb-58e9af78ae99',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'SettledCostUSD',
            'Settled Cost USD',
            'Final settled USD cost charged by this item.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9d96455-9d1c-4ffe-aac6-d04521d57327' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'SourceHash')) BEGIN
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
            'b9d96455-9d1c-4ffe-aac6-d04521d57327',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'SourceHash',
            'Source Hash',
            'Canonical SourceHash recorded when this item completed or skipped unchanged.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e72aad98-2b7a-486b-aac1-1a57c0eddf5f' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'ResultPayloadJSON')) BEGIN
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
            'e72aad98-2b7a-486b-aac1-1a57c0eddf5f',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'ResultPayloadJSON',
            'Result Payload JSON',
            'Structured JSON outcome payload returned by the item processor.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f6684d26-136e-4705-b597-bcdb2084ea85' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'ErrorMessage')) BEGIN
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
            'f6684d26-136e-4705-b597-bcdb2084ea85',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'ErrorMessage',
            'Error Message',
            'Error diagnostic captured if this item failed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '85921055-4688-49f1-b9b0-2440b44fe694' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'StartedAt')) BEGIN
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
            '85921055-4688-49f1-b9b0-2440b44fe694',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'StartedAt',
            'Started At',
            'UTC timestamp when worker execution began for this item.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f9d833cd-e1d4-4c0b-a5dd-e83167b79dae' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = 'CompletedAt')) BEGIN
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
            'f9d833cd-e1d4-4c0b-a5dd-e83167b79dae',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
            'CompletedAt',
            'Completed At',
            'UTC timestamp when this item reached a terminal status.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b3b862b0-ba76-4cc2-969c-3c6d6062457d' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = '__mj_CreatedAt')) BEGIN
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
            'b3b862b0-ba76-4cc2-969c-3c6d6062457d',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6fa5c38-5139-427c-9dac-b2585ea6fd81' OR (EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'b6fa5c38-5139-427c-9dac-b2585ea6fd81',
            '4D0841B0-3387-421C-B236-ABA07CF71474', -- Entity: MJ: Process Run Items
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a903d68c-9520-47ea-9fec-8c9bc48d94de' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'ControlIntent')) BEGIN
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
            'a903d68c-9520-47ea-9fec-8c9bc48d94de',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'ControlIntent',
            'Control Intent',
            'Distinct durable control intent separating resumable Pause from terminal Cancel (RSP-1).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'None',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '94ed72d1-41e4-4c15-bebe-265c9d1b9e49' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'ControlGeneration')) BEGIN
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
            '94ed72d1-41e4-4c15-bebe-265c9d1b9e49',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'ControlGeneration',
            'Control Generation',
            'Monotonic control generation incremented on pause, resume, or cancel to fence stale workers.',
            'bigint',
            8,
            19,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a9f60927-6aba-46a1-8fbf-391cbfbf8baa' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'ExecutionMode')) BEGIN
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
            'a9f60927-6aba-46a1-8fbf-391cbfbf8baa',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'ExecutionMode',
            'Execution Mode',
            'Execution mode active for this Process Run (InMemory or Queue).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'InMemory',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7dafbc05-dde9-4146-852c-f9e05e333add' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'CostCapUSD')) BEGIN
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
            '7dafbc05-dde9-4146-852c-f9e05e333add',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'CostCapUSD',
            'Cost Cap USD',
            'Hard USD cost ceiling enforced for this Process Run.',
            'decimal',
            9,
            18,
            6,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd1d6ad5d-e63e-4fb5-97ab-11964b51cc87' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'ReservedCostUSD')) BEGIN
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
            'd1d6ad5d-e63e-4fb5-97ab-11964b51cc87',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'ReservedCostUSD',
            'Reserved Cost USD',
            'USD cost currently reserved by in-flight work items.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a9ca2f9f-2377-487d-aa53-9329496ee250' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'SettledCostUSD')) BEGIN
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
            'a9ca2f9f-2377-487d-aa53-9329496ee250',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'SettledCostUSD',
            'Settled Cost USD',
            'USD cost settled across completed work items in this run.',
            'decimal',
            9,
            18,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5548486d-99a8-493f-bb14-985cffd51459' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'UnchangedSkippedCount')) BEGIN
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
            '5548486d-99a8-493f-bb14-985cffd51459',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'UnchangedSkippedCount',
            'Unchanged Skipped Count',
            'Count of items skipped cleanly due to matching SourceHash or watermark.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7db64121-b4f2-45f5-a919-f42ee4493ba9' OR (EntityID = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND Name = 'ReviewHoldCount')) BEGIN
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
            '7db64121-b4f2-45f5-a919-f42ee4493ba9',
            '9989A9A4-5546-4552-A765-B27EE399BFEA', -- Entity: MJ: Process Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA'),
            'ReviewHoldCount',
            'Review Hold Count',
            'Count of items held for human or identity disambiguation review.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'caf04a12-7319-4321-b032-5632d8de3773' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'ID')) BEGIN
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
            'caf04a12-7319-4321-b032-5632d8de3773',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c3f808de-a6c7-41e8-a411-2368e9f837be' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'DocumentID')) BEGIN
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
            'c3f808de-a6c7-41e8-a411-2368e9f837be',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'DocumentID',
            'Document ID',
            NULL,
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
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7a3ac637-1015-4704-adec-ff25f976723b' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'RecordDigestID')) BEGIN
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
            '7a3ac637-1015-4704-adec-ff25f976723b',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'RecordDigestID',
            'Record Digest ID',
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
            '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '97679a00-df4e-424e-a95c-9dc2659cc4de' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'RequestedByUserID')) BEGIN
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
            '97679a00-df4e-424e-a95c-9dc2659cc4de',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'RequestedByUserID',
            'Requested By User ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4036ac74-7399-4673-b825-36bed8bd21fc' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'IdempotencyKey')) BEGIN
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
            '4036ac74-7399-4673-b825-36bed8bd21fc',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'IdempotencyKey',
            'Idempotency Key',
            'Caller-supplied idempotency key preventing duplicate builds.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0ea647ab-826f-4a09-8229-1ef30fed797f' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'MaxAgeSeconds')) BEGIN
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
            '0ea647ab-826f-4a09-8229-1ef30fed797f',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'MaxAgeSeconds',
            'Max Age Seconds',
            'Maximum acceptable age in seconds for reusing a recent authorized digest version.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'de7405ea-600a-42a4-946c-15595dd73764' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'ForceRefresh')) BEGIN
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
            'de7405ea-600a-42a4-946c-15595dd73764',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'ForceRefresh',
            'Force Refresh',
            'Whether the caller requested forced source recollection regardless of age.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b459a50-e173-4b64-8ee3-cab182970217' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'Status')) BEGIN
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
            '1b459a50-e173-4b64-8ee3-cab182970217',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'Status',
            'Status',
            'Lifecycle status of the individual caller subscription.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Pending',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '066ccf60-5e88-4257-9f12-9580e3ca867e' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = 'CompletedAt')) BEGIN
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
            '066ccf60-5e88-4257-9f12-9580e3ca867e',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
            'CompletedAt',
            'Completed At',
            'UTC timestamp when this caller request completed or was withdrawn.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1d28a1fa-13d2-4e71-99e7-0f5f9c0d0d73' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = '__mj_CreatedAt')) BEGIN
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
            '1d28a1fa-13d2-4e71-99e7-0f5f9c0d0d73',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '92a1611b-2834-48c3-b499-6da7fc4eaa71' OR (EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '92a1611b-2834-48c3-b499-6da7fc4eaa71',
            '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', -- Entity: MJ: Record Digest Requests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df5fc6e4-d7c5-4602-a3dd-7882982b0356' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'ID')) BEGIN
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
            'df5fc6e4-d7c5-4602-a3dd-7882982b0356',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1578b6c9-9241-4794-ab48-b2aaacc5f1fe' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'RecordDigestTypeID')) BEGIN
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
            '1578b6c9-9241-4794-ab48-b2aaacc5f1fe',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'RecordDigestTypeID',
            'Record Digest Type ID',
            NULL,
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
            'D734F874-B381-47FA-9F8C-8F350F67F303',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3d34af95-f90f-46a9-b469-07c7637c61ee' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'SourceKey')) BEGIN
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
            '3d34af95-f90f-46a9-b469-07c7637c61ee',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'SourceKey',
            'Source Key',
            'Stable identifier for this source within the digest type and owning app.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '309415b5-e8c8-4d13-9ac3-75f80cdf6c6c' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'OwnerApp')) BEGIN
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
            '309415b5-e8c8-4d13-9ac3-75f80cdf6c6c',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'OwnerApp',
            'Owner App',
            'Owning application or OpenApp package that contributed this source.',
            'nvarchar',
            300,
            0,
            0,
            0,
            'MJ Core',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'de41babb-c3e0-4204-b304-6ed712be015f' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'Kind')) BEGIN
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
            'de41babb-c3e0-4204-b304-6ed712be015f',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'Kind',
            'Kind',
            'Evidence source family (ForeignKey, Graph, Semantic, Web, Plugin).',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6367100-ce02-4c9b-ae8e-3e952dd97af6' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'ProviderKey')) BEGIN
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
            'b6367100-ce02-4c9b-ae8e-3e952dd97af6',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'ProviderKey',
            'Provider Key',
            'Registered IRecordDigestSourceProvider key implementing this source.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '813e1d0f-3850-4503-8216-e104de538095' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'ProviderVersion')) BEGIN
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
            '813e1d0f-3850-4503-8216-e104de538095',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'ProviderVersion',
            'Provider Version',
            'Version string of the registered source provider.',
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '325cbc8f-fe18-46ee-9d10-96fe83d58eaf' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'SourceEntityID')) BEGIN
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
            '325cbc8f-fe18-46ee-9d10-96fe83d58eaf',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'SourceEntityID',
            'Source Entity ID',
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c7a8f3eb-c78c-4b12-8ac9-77863c6bcc28' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'PathExpression')) BEGIN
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
            'c7a8f3eb-c78c-4b12-8ac9-77863c6bcc28',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'PathExpression',
            'Path Expression',
            'Allowlisted relationship path expression (for example Entity.JoinField) for ForeignKey or Graph traversal.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '65eec46e-e360-4da7-aa5f-9d03d8d5779d' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'FilterExpression')) BEGIN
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
            '65eec46e-e360-4da7-aa5f-9d03d8d5779d',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'FilterExpression',
            'Filter Expression',
            'Optional safe filter predicate restricting candidate records from this source.',
            'nvarchar',
            2000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4fe71c9a-726f-4680-a7c3-b4c91d45afad' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'AllowedFieldsJSON')) BEGIN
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
            '4fe71c9a-726f-4680-a7c3-b4c91d45afad',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'AllowedFieldsJSON',
            'Allowed Fields JSON',
            'JSON array of explicitly allowlisted field names permitted for projection from this source.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '151d92d3-5412-49a9-a685-3844b2e9e075' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'Guidance')) BEGIN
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
            '151d92d3-5412-49a9-a685-3844b2e9e075',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'Guidance',
            'Guidance',
            'Source-specific guidance provided to the evidence ranker and writer.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c756c467-3c2e-4993-9b59-12058c12f608' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'Sequence')) BEGIN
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
            'c756c467-3c2e-4993-9b59-12058c12f608',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'Sequence',
            'Sequence',
            'Execution and display priority order (lower values run first).',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5f854612-99f5-4be9-93ad-ee722357745f' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'TrustTier')) BEGIN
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
            '5f854612-99f5-4be9-93ad-ee722357745f',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'TrustTier',
            'Trust Tier',
            'Trust classification of evidence produced by this source.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Medium',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '18cd8e2b-a960-444a-8b44-256296013793' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'IdentityThreshold')) BEGIN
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
            '18cd8e2b-a960-444a-8b44-256296013793',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'IdentityThreshold',
            'Identity Threshold',
            'Optional stricter identity match threshold overriding the parent digest type threshold.',
            'decimal',
            5,
            5,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '58ea6019-6d71-4e11-be4a-d9384fa286f3' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'MaxRecords')) BEGIN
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
            '58ea6019-6d71-4e11-be4a-d9384fa286f3',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'MaxRecords',
            'Max Records',
            'Optional per-source maximum records limit (cannot exceed parent type MaxRecords).',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '97fe19f0-43a5-4a43-be03-d96ba640d754' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'MaxDepth')) BEGIN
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
            '97fe19f0-43a5-4a43-be03-d96ba640d754',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'MaxDepth',
            'Max Depth',
            'Optional per-source maximum traversal depth (cannot exceed parent type MaxDepth).',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '60b425d2-4d70-43cc-bb17-d0590f782c2e' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'MaxCostUSD')) BEGIN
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
            '60b425d2-4d70-43cc-bb17-d0590f782c2e',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'MaxCostUSD',
            'Max Cost USD',
            'Optional per-source cost ceiling in USD (cannot exceed parent type MaxCostUSD).',
            'decimal',
            9,
            18,
            6,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bfe95242-653d-43d0-95a7-b3df379cffca' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'ConfigurationJSON')) BEGIN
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
            'bfe95242-653d-43d0-95a7-b3df379cffca',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'ConfigurationJSON',
            'Configuration JSON',
            'Provider-specific JSON configuration payload.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e5e7e376-54a1-4b30-9fa7-9ba423eda48f' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = 'Enabled')) BEGIN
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
            'e5e7e376-54a1-4b30-9fa7-9ba423eda48f',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
            'Enabled',
            'Enabled',
            'Whether this contributed source is enabled for digest generation.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4b6d40bc-0de1-4beb-b74c-d07e6437689b' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = '__mj_CreatedAt')) BEGIN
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
            '4b6d40bc-0de1-4beb-b74c-d07e6437689b',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '91cddead-d971-4f15-a375-a917e2a8f6c3' OR (EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '91cddead-d971-4f15-a375-a917e2a8f6c3',
            'BAFAD614-B8FF-41B9-BBBD-CD819D204479', -- Entity: MJ: Record Digest Type Sources
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6644e35a-8abb-45fb-878c-b51ae9964f08' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'ID')) BEGIN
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
            '6644e35a-8abb-45fb-878c-b51ae9964f08',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '73328f8f-3cbd-4cdc-b44b-4450423a4d05' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'ScopeKind')) BEGIN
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
            '73328f8f-3cbd-4cdc-b44b-4450423a4d05',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'ScopeKind',
            'Scope Kind',
            'Scope category of this revocation epoch (Global, Entity, Role, App, Source, Subject, Consent, License, Purpose).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cbf43815-7805-4327-ae13-428ba76b9cb9' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'ScopeKey')) BEGIN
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
            'cbf43815-7805-4327-ae13-428ba76b9cb9',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'ScopeKey',
            'Scope Key',
            'Identifier of the scoped subject, role, app, entity, or source.',
            'nvarchar',
            510,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '55c03b36-2dad-45ed-a07c-44311c45dc28' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'Generation')) BEGIN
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
            '55c03b36-2dad-45ed-a07c-44311c45dc28',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'Generation',
            'Generation',
            'Current monotonic generation number; advancing invalidates digests bound to older generations.',
            'bigint',
            8,
            19,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0b927436-6838-43df-8642-27560eaae5a0' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'LastReason')) BEGIN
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
            '0b927436-6838-43df-8642-27560eaae5a0',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'LastReason',
            'Last Reason',
            'Reason recorded when this epoch was last advanced.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '03e4df85-4be4-4fd8-b501-64a9dd7fc0b3' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'AdvancedByUserID')) BEGIN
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
            '03e4df85-4be4-4fd8-b501-64a9dd7fc0b3',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'AdvancedByUserID',
            'Advanced By User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8a37cee2-0968-42d7-aa69-87eabb74546c' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = 'AdvancedAt')) BEGIN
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
            '8a37cee2-0968-42d7-aa69-87eabb74546c',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
            'AdvancedAt',
            'Advanced At',
            'UTC timestamp when this epoch generation was last advanced.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ca8ce36d-ffa7-4f7b-be17-38a081f9bbb0' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = '__mj_CreatedAt')) BEGIN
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
            'ca8ce36d-ffa7-4f7b-be17-38a081f9bbb0',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '65d3a403-40f2-42c5-85a5-57434c843c89' OR (EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '65d3a403-40f2-42c5-85a5-57434c843c89',
            '07E4C260-3592-4E14-9293-D0D22BF22620', -- Entity: MJ: Record Digest Epoches
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '79d719a8-dbdd-41d2-94c4-344433ddc85e' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'ExecutionMode')) BEGIN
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
            '79d719a8-dbdd-41d2-94c4-344433ddc85e',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'ExecutionMode',
            'Execution Mode',
            'Execution mode for the Record Process (InMemory or Queue).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'InMemory',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4c08371-f9e7-41e1-be9a-b741ae28a8d6' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'WorkQueueTopicID')) BEGIN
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
            'b4c08371-f9e7-41e1-be9a-b741ae28a8d6',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'WorkQueueTopicID',
            'Work Queue Topic ID',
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
            'F4D03836-2513-4E94-9BA4-0CD3D968B849',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bdb99d2b-8361-4094-b6f0-9fee81043a60' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'WorkQueueSubscriptionID')) BEGIN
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
            'bdb99d2b-8361-4094-b6f0-9fee81043a60',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'WorkQueueSubscriptionID',
            'Work Queue Subscription ID',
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
            'F75584C0-1BB2-4645-AA4C-24D35B43D45A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '62d6f434-7984-47e3-9b00-913a32749e31' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'RunAsUserID')) BEGIN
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
            '62d6f434-7984-47e3-9b00-913a32749e31',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'RunAsUserID',
            'Run As User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7e3bfe1f-03f9-47ba-9a7f-72ac4b1d6c0a' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'RunCostCapUSD')) BEGIN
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
            '7e3bfe1f-03f9-47ba-9a7f-72ac4b1d6c0a',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'RunCostCapUSD',
            'Run Cost Cap USD',
            'Hard run-level cost ceiling in USD enforced before admitting work items.',
            'decimal',
            9,
            18,
            6,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c10e89af-26a8-46c7-ac72-a023c94e2200' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'CostCurrency')) BEGIN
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
            'c10e89af-26a8-46c7-ac72-a023c94e2200',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'CostCurrency',
            'Cost Currency',
            'ISO currency code for the process cost cap (default USD).',
            'nvarchar',
            20,
            0,
            0,
            0,
            'USD',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '18e5ea9b-f815-4df5-a889-fb9abc48c596' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'ScheduleMode')) BEGIN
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
            '18e5ea9b-f815-4df5-a889-fb9abc48c596',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'ScheduleMode',
            'Schedule Mode',
            'Calendar scheduling mode (Cron, LastDay, Evenly Spread Weekly, Evenly Spread Monthly, Evenly Spread Quarterly).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Cron',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '74e8eb01-673c-4ec1-99dc-a4f402a1c78b' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'SpreadSlotSeed')) BEGIN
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
            '74e8eb01-673c-4ec1-99dc-a4f402a1c78b',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'SpreadSlotSeed',
            'Spread Slot Seed',
            'Fixed deterministic seed used to hash records into list-edit-stable spread slots.',
            'nvarchar',
            256,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '24969333-557a-407b-9f28-f9f7addebd50' OR (EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = 'MissedRunPolicy')) BEGIN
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
            '24969333-557a-407b-9f28-f9f7addebd50',
            'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', -- Entity: MJ: Record Processes
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
            'MissedRunPolicy',
            'Missed Run Policy',
            'Missed-run recovery policy applied after downtime (Skip, RunOnce, RunAll).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'RunOnce',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aed037b9-ee3e-468c-b2a4-66605b2d47d4' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'ID')) BEGIN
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
            'aed037b9-ee3e-468c-b2a4-66605b2d47d4',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'ID',
            'ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c3d1fce3-1efc-4d7d-a851-51802ac76df3' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'RecordDigestTypeID')) BEGIN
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
            'c3d1fce3-1efc-4d7d-a851-51802ac76df3',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'RecordDigestTypeID',
            'Record Digest Type ID',
            NULL,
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
            'D734F874-B381-47FA-9F8C-8F350F67F303',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e0278eb2-87fe-447f-a2dc-7a8808d52c9b' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'EntityID')) BEGIN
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
            'e0278eb2-87fe-447f-a2dc-7a8808d52c9b',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'EntityID',
            'Entity ID',
            NULL,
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd480a640-d18d-47ba-a0ed-05535de67075' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'RecordID')) BEGIN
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
            'd480a640-d18d-47ba-a0ed-05535de67075',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'RecordID',
            'Record ID',
            'Compact serialized primary key of the target record (paired with EntityID).',
            'nvarchar',
            900,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '317c7ab6-677f-4e41-93b9-65cf4f2767a1' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'ProfileHash')) BEGIN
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
            '317c7ab6-677f-4e41-93b9-65cf4f2767a1',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'ProfileHash',
            'Profile Hash',
            'SHA-256 hash of the audience, purpose, exclusions, and security partition isolating separate digest histories.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '51bd3f52-ee60-4ef5-8b13-93bbd0e7187d' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'AudienceProfileJSON')) BEGIN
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
            '51bd3f52-ee60-4ef5-8b13-93bbd0e7187d',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'AudienceProfileJSON',
            'Audience Profile JSON',
            'Canonical JSON representation of the audience and exclusion profile bound to this document.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '49474f73-767c-4d4d-8bb6-f560a2adf151' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'ArtifactID')) BEGIN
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
            '49474f73-767c-4d4d-8bb6-f560a2adf151',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'ArtifactID',
            'Artifact ID',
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
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '942a2d06-23e9-4646-aaa5-1f0f3da0793f' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'RecordArtifactID')) BEGIN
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
            '942a2d06-23e9-4646-aaa5-1f0f3da0793f',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'RecordArtifactID',
            'Record Artifact ID',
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
            'E70CB104-6DDB-4590-938B-988D5ECCBA80',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd3529f20-d087-4de1-a2e2-425c945717e4' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'LatestDigestID')) BEGIN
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
            'd3529f20-d087-4de1-a2e2-425c945717e4',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'LatestDigestID',
            'Latest Digest ID',
            'Identifier of the latest published RecordDigest row for this document.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ba43ec2a-abce-401b-a4c4-72190d383a40' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'LatestArtifactVersionID')) BEGIN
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
            'ba43ec2a-abce-401b-a4c4-72190d383a40',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'LatestArtifactVersionID',
            'Latest Artifact Version ID',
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
            'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c003a04b-7be3-4dca-821a-91caa53d7cff' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'CurrentGeneration')) BEGIN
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
            'c003a04b-7be3-4dca-821a-91caa53d7cff',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'CurrentGeneration',
            'Current Generation',
            'Monotonically increasing build generation counter used for single-flight coalescing and stale-worker fencing.',
            'bigint',
            8,
            19,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c2b343d7-ad3e-477c-90d4-849eaaafeda2' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = 'Status')) BEGIN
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
            'c2b343d7-ad3e-477c-90d4-849eaaafeda2',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
            'Status',
            'Status',
            'Lifecycle status of the document identity (Active, Revoked, Archived).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '02aa5cea-e7fa-495a-81cd-e0fc48037f9b' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = '__mj_CreatedAt')) BEGIN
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
            '02aa5cea-e7fa-495a-81cd-e0fc48037f9b',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1cb138f3-b94c-4e32-8e27-e16b84900657' OR (EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '1cb138f3-b94c-4e32-8e27-e16b84900657',
            '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', -- Entity: MJ: Record Digest Documents
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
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

/* SQL text to sync entity unique keys (12 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('2c345f01-776e-4478-b356-af8c158eaf6f', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'UQ_ProcessScheduleState_Process_Occurrence', 'RecordProcessID,OccurrenceKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a238c536-f780-451c-97a3-691ca7f27cdf', '07E4C260-3592-4E14-9293-D0D22BF22620', 'UQ_RecordDigestEpoch_Scope', 'ScopeKind,ScopeKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('115d2c54-d1d1-4f5c-85e4-e633cbf6b613', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'UQ_RecordDigest_Document_Generation', 'DocumentID,Generation', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('ad160573-989f-4d2a-8724-b5b1449107bb', '4D0841B0-3387-421C-B236-ABA07CF71474', 'UQ_ProcessRunItem_Run_Key', 'ProcessRunID,LogicalItemKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('0edaa22f-6f19-43d9-9213-73b59b04df25', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'UQ_RecordDigestRequest_User_Idempotency', 'RequestedByUserID,IdempotencyKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('df990162-47ef-4159-a3b4-aa6e40eebcb5', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'UQ_InboxAccount_NativeVirtual_Owner_ChannelType', 'OwnerUserID,ChannelTypeID', '([AccountScope]=N''Native Virtual'' AND [OwnerUserID] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('66325ea1-7349-47b0-9e3c-ccdeb5015842', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'UQ_RecordDigestDocument_Identity', 'RecordDigestTypeID,EntityID,RecordID,ProfileHash', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('399b4776-23d5-47dd-854e-5be61d473962', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'UQ_RecordDigestCitation_Digest_Claim_Seq', 'RecordDigestID,ClaimNumber,Sequence', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a6748139-f5b9-4106-9631-b163be9a9941', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'UQ_RecordDigestTypeSource_Type_App_Key', 'RecordDigestTypeID,OwnerApp,SourceKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('0ae4f9fb-50ef-472b-b167-969865b2d422', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'UQ_RecordDigestType_Entity_TypeKey', 'EntityID,TypeKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a8061b4e-98ea-4ecc-aea1-4a334a2539dc', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'UQ_RecordArtifact_WorkflowDraft', 'EntityID,RecordID', '([Role]=N''Workflow Draft'')');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('f7906487-6d30-4a5c-93a1-960ddf3e3ca2', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'UQ_RecordArtifact_WorkflowDraft_Artifact', 'ArtifactID', '([Role]=N''Workflow Draft'')');

/* SQL text to sync entity indexes (208 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '20b3d7d3-8623-40ce-9a38-b1bd263f47d5', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'PK_ProcessScheduleState', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND existing.[Name] = 'PK_ProcessScheduleState');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2b290125-de1b-4016-b262-e163fe9a1e55', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'UQ_ProcessScheduleState_Process_Occurrence', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND existing.[Name] = 'UQ_ProcessScheduleState_Process_Occurrence');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '11074104-7ecd-430d-a04a-d3988297b94a', '4D0841B0-3387-421C-B236-ABA07CF71474', 'IX_ProcessRunItem_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND existing.[Name] = 'IX_ProcessRunItem_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c77afc6d-e9ec-4e51-b812-8485933621d5', '4D0841B0-3387-421C-B236-ABA07CF71474', 'PK_ProcessRunItem', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND existing.[Name] = 'PK_ProcessRunItem');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '24f4c984-df82-47ae-9ace-a3285a23e4bd', '4D0841B0-3387-421C-B236-ABA07CF71474', 'UQ_ProcessRunItem_Run_Key', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND existing.[Name] = 'UQ_ProcessRunItem_Run_Key');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2406838d-279c-41c4-be54-7b99ca669b95', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'PK_RecordDigestTypeSource', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND existing.[Name] = 'PK_RecordDigestTypeSource');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8a2a1034-e56e-4efb-856c-087855dbe97e', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'UQ_RecordDigestTypeSource_Type_App_Key', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND existing.[Name] = 'UQ_RecordDigestTypeSource_Type_App_Key');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '69074928-c3a3-42d8-9e2e-a03a05a489d7', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'PK_RecordDigestType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'PK_RecordDigestType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '003c5df3-ac71-4d6c-9737-2b2a705f35d4', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'UQ_RecordDigestType_Entity_TypeKey', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'UQ_RecordDigestType_Entity_TypeKey');

/* SQL text to sync 2 entity field value row(s) for entity field ID 79D719A8-DBDD-41D2-94C4-344433DDC85E */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb554a69-2928-4647-93b2-d68f4398a398', '79D719A8-DBDD-41D2-94C4-344433DDC85E', 1, 'InMemory', 'InMemory', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('01801f5d-a3f8-4dcf-a5be-e90f83060757', '79D719A8-DBDD-41D2-94C4-344433DDC85E', 2, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 79D719A8-DBDD-41D2-94C4-344433DDC85E */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='79D719A8-DBDD-41D2-94C4-344433DDC85E';

/* SQL text to sync 5 entity field value row(s) for entity field ID 18E5EA9B-F815-4DF5-A889-FB9ABC48C596 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2dd6c6ea-3498-4603-9d04-59922b550448', '18E5EA9B-F815-4DF5-A889-FB9ABC48C596', 1, 'Cron', 'Cron', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('daa1e7c0-071f-4307-aa9c-14884173b867', '18E5EA9B-F815-4DF5-A889-FB9ABC48C596', 2, 'Evenly Spread Monthly', 'Evenly Spread Monthly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f69e9407-008a-460e-b1bb-cf7748529e0c', '18E5EA9B-F815-4DF5-A889-FB9ABC48C596', 3, 'Evenly Spread Quarterly', 'Evenly Spread Quarterly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e38f0740-b850-4ed2-9dab-b037c95ff618', '18E5EA9B-F815-4DF5-A889-FB9ABC48C596', 4, 'Evenly Spread Weekly', 'Evenly Spread Weekly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('75430330-00fd-46d5-8e72-a45623a8ae6e', '18E5EA9B-F815-4DF5-A889-FB9ABC48C596', 5, 'LastDay', 'LastDay', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 18E5EA9B-F815-4DF5-A889-FB9ABC48C596 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='18E5EA9B-F815-4DF5-A889-FB9ABC48C596';

/* SQL text to sync 3 entity field value row(s) for entity field ID 24969333-557A-407B-9F28-F9F7ADDEBD50 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('451613e2-edda-4429-bfce-f84ce64be2a9', '24969333-557A-407B-9F28-F9F7ADDEBD50', 1, 'RunAll', 'RunAll', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f450f455-d387-4869-9ae3-a99b4d089766', '24969333-557A-407B-9F28-F9F7ADDEBD50', 2, 'RunOnce', 'RunOnce', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('76710f7b-0925-4d5f-94f2-150ef21818ef', '24969333-557A-407B-9F28-F9F7ADDEBD50', 3, 'Skip', 'Skip', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 24969333-557A-407B-9F28-F9F7ADDEBD50 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='24969333-557A-407B-9F28-F9F7ADDEBD50';

/* SQL text to sync 1 entity field value row(s) for entity field ID 58345D95-711E-470F-BD28-1AA4AD8214D2 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('02a6a711-df63-43ee-b549-a66718f20d41', '58345D95-711E-470F-BD28-1AA4AD8214D2', 8, 'Record Digest', 'Record Digest', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to sync 3 entity field value row(s) for entity field ID A903D68C-9520-47EA-9FEC-8C9BC48D94DE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5a9b5e5c-ec13-4c5d-8825-466601e09ccd', 'A903D68C-9520-47EA-9FEC-8C9BC48D94DE', 1, 'Cancel', 'Cancel', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('01f28029-cabf-46b0-9e32-3207463b25ee', 'A903D68C-9520-47EA-9FEC-8C9BC48D94DE', 2, 'None', 'None', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8beb5d92-a2c3-4dd3-b3aa-5c0f42050110', 'A903D68C-9520-47EA-9FEC-8C9BC48D94DE', 3, 'Pause', 'Pause', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A903D68C-9520-47EA-9FEC-8C9BC48D94DE */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A903D68C-9520-47EA-9FEC-8C9BC48D94DE';

/* SQL text to sync 2 entity field value row(s) for entity field ID A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f4e76fcb-4038-437e-9be4-e8644e2221ad', 'A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA', 1, 'InMemory', 'InMemory', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ef1a3ad9-d26e-4a1f-9a89-65875f468aff', 'A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA', 2, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA';

/* SQL text to sync 3 entity field value row(s) for entity field ID FF84A6E8-620E-4AB1-844D-90D5F8A6BE40 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('882ecd8d-cbf1-4ff4-980b-a2299ffb46ac', 'FF84A6E8-620E-4AB1-844D-90D5F8A6BE40', 5, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=6 WHERE ID='77A7617B-B3E9-4330-911C-2959FB29DB18';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=7 WHERE ID='04C87753-BF1B-4AC9-B255-EEB39E204A45';

/* SQL text to sync 7 entity field value row(s) for entity field ID FF03928D-9FED-4F06-A605-A1FEF16A5E2A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c0deea56-ee9d-423c-a42d-03976c4827d8', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aa0a6bb2-870a-48ef-bf4f-143f9af796f3', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 2, 'Completed', 'Completed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('21377d94-822e-4b01-b1c7-9a1c09fcd531', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 3, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f3dcd10f-6a7c-4c73-8a5f-121626f78bb6', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 4, 'Leased', 'Leased', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6f6f89ff-543c-4222-9e96-1c213cd31dd4', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 5, 'Queued', 'Queued', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4a0b87b7-6e73-4296-87fd-8429fea3bcfe', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 6, 'Review Hold', 'Review Hold', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('40223e17-a79a-4c41-8b93-4f1e8f344af1', 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A', 7, 'Skipped Unchanged', 'Skipped Unchanged', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID FF03928D-9FED-4F06-A605-A1FEF16A5E2A */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='FF03928D-9FED-4F06-A605-A1FEF16A5E2A';

/* SQL text to sync 5 entity field value row(s) for entity field ID 29617860-E42C-4132-BA4D-2E0173450ED3 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d06ce77f-0b03-4099-b9c7-2cfbb5c50c2c', '29617860-E42C-4132-BA4D-2E0173450ED3', 1, 'Completed', 'Completed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ffdf7b23-c9ab-4710-a63d-d9b7e3a7fc5c', '29617860-E42C-4132-BA4D-2E0173450ED3', 2, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1a563397-5316-46c9-b8a0-6f28a437410b', '29617860-E42C-4132-BA4D-2E0173450ED3', 3, 'Running', 'Running', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('be8a5cc4-acc8-4726-81ee-63d44f25e9bd', '29617860-E42C-4132-BA4D-2E0173450ED3', 4, 'Scheduled', 'Scheduled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fbad34b2-8e54-4cda-afcd-de9d557705d1', '29617860-E42C-4132-BA4D-2E0173450ED3', 5, 'Skipped', 'Skipped', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 29617860-E42C-4132-BA4D-2E0173450ED3 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='29617860-E42C-4132-BA4D-2E0173450ED3';

/* SQL text to sync 3 entity field value row(s) for entity field ID 153E6A42-A479-4D73-8A74-357737380056 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4efe03b8-affe-410e-8812-245199c7e2f6', '153E6A42-A479-4D73-8A74-357737380056', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d46c0197-c249-4c63-b4f1-87c7453b2932', '153E6A42-A479-4D73-8A74-357737380056', 2, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('030d874b-7c17-4243-9157-5e8e4c7e5748', '153E6A42-A479-4D73-8A74-357737380056', 3, 'Draft', 'Draft', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 153E6A42-A479-4D73-8A74-357737380056 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='153E6A42-A479-4D73-8A74-357737380056';

/* SQL text to sync 5 entity field value row(s) for entity field ID DE41BABB-C3E0-4204-B304-6ED712BE015F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d71a2aed-7ad1-41d3-b75b-3d8a62221bc9', 'DE41BABB-C3E0-4204-B304-6ED712BE015F', 1, 'ForeignKey', 'ForeignKey', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4a3f8d0b-0849-46e0-9629-6b5cd9958c9d', 'DE41BABB-C3E0-4204-B304-6ED712BE015F', 2, 'Graph', 'Graph', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d7ac248f-9b9e-4f73-8665-97f8b5362895', 'DE41BABB-C3E0-4204-B304-6ED712BE015F', 3, 'Plugin', 'Plugin', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('42ae8b56-5d52-418f-bebb-d078778cc048', 'DE41BABB-C3E0-4204-B304-6ED712BE015F', 4, 'Semantic', 'Semantic', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0839b029-33f8-425e-a408-6013e0a27da7', 'DE41BABB-C3E0-4204-B304-6ED712BE015F', 5, 'Web', 'Web', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID DE41BABB-C3E0-4204-B304-6ED712BE015F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='DE41BABB-C3E0-4204-B304-6ED712BE015F';

/* SQL text to sync 5 entity field value row(s) for entity field ID 5F854612-99F5-4BE9-93AD-EE722357745F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('810293cb-3f8a-4869-88fa-c367542a615d', '5F854612-99F5-4BE9-93AD-EE722357745F', 1, 'External', 'External', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c3b1b1f3-41bb-487c-982f-9f94e3dfb1af', '5F854612-99F5-4BE9-93AD-EE722357745F', 2, 'First Person', 'First Person', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('97d1accb-0c7c-4e79-8bc2-0db92c8b705f', '5F854612-99F5-4BE9-93AD-EE722357745F', 3, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a899a682-74c4-4728-ab5c-fbe1cca188d5', '5F854612-99F5-4BE9-93AD-EE722357745F', 4, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9c3ee91f-3a4b-4382-9698-ef994214ae34', '5F854612-99F5-4BE9-93AD-EE722357745F', 5, 'Medium', 'Medium', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 5F854612-99F5-4BE9-93AD-EE722357745F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='5F854612-99F5-4BE9-93AD-EE722357745F';

/* SQL text to sync 9 entity field value row(s) for entity field ID 73328F8F-3CBD-4CDC-B44B-4450423A4D05 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9e56f276-cfb1-4ae2-93b0-c625828319f4', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 1, 'App', 'App', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5c95530a-74b2-4078-a75f-d7546b71a3db', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 2, 'Consent', 'Consent', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8a124cf0-0b04-4793-b080-11d0b379183e', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 3, 'Entity', 'Entity', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('202dfd08-9cc2-4ae4-8624-e28acb3fd0f5', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 4, 'Global', 'Global', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5d6d160a-4a7c-416a-993c-d56be4c35e65', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 5, 'License', 'License', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a57bd1ef-44ea-46bd-968b-ffa45617e9bc', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 6, 'Purpose', 'Purpose', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8cad97ed-96db-4e1a-a345-6bdddcb12104', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 7, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c0193063-73c0-4058-933a-ee02b165fcec', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 8, 'Source', 'Source', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('70f7019a-374f-4989-a2e9-16136c985d1a', '73328F8F-3CBD-4CDC-B44B-4450423A4D05', 9, 'Subject', 'Subject', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 73328F8F-3CBD-4CDC-B44B-4450423A4D05 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='73328F8F-3CBD-4CDC-B44B-4450423A4D05';

/* SQL text to sync 3 entity field value row(s) for entity field ID C2B343D7-AD3E-477C-90D4-849EAAAFEDA2 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d59ba64b-46e0-4be6-9cc5-e3f656ed60de', 'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aa959387-e480-4fb0-9302-14323e90b20b', 'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2', 2, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6d23f84b-d9bd-4365-adb8-3b936176e395', 'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2', 3, 'Revoked', 'Revoked', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID C2B343D7-AD3E-477C-90D4-849EAAAFEDA2 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C2B343D7-AD3E-477C-90D4-849EAAAFEDA2';

/* SQL text to sync 10 entity field value row(s) for entity field ID 0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ad11a2f7-3535-4b01-b956-75ec2dd18957', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('629d04a1-d8f1-4d42-ad71-789f0431301f', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 2, 'Collecting', 'Collecting', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c5bb404a-473d-4c1c-be77-106657c00e7b', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 3, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d41d33c4-7c5b-494a-bfd5-cca9aa4b3595', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 4, 'Identity Review', 'Identity Review', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('755d29e2-a599-4325-a6bb-1f30fba7f9a8', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 5, 'Limited', 'Limited', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('13af1a1d-c32d-4f56-9abe-3e4a996c3e55', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 6, 'Queued', 'Queued', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('287a7498-f381-4b40-9724-f04da913ae66', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 7, 'Ready', 'Ready', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('27dfe9f2-f0af-4e01-95e3-4ff295fdda11', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 8, 'Revoked', 'Revoked', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fdfb5070-0d70-4c2f-babf-227d7ddea60d', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 9, 'Unchanged', 'Unchanged', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8ece7013-15db-4a74-9672-35fd55e5a1ea', '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A', 10, 'Writing', 'Writing', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A';

/* SQL text to sync 5 entity field value row(s) for entity field ID 6FB87BA3-D1D5-410F-8556-714D50891A16 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1c5148ea-269b-4cfe-8b02-92b6b4f3bd4d', '6FB87BA3-D1D5-410F-8556-714D50891A16', 1, 'Cost Cap', 'Cost Cap', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a29050c8-9697-497b-88bc-57168dfb5356', '6FB87BA3-D1D5-410F-8556-714D50891A16', 2, 'Depth Limit', 'Depth Limit', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4ce34257-0c00-47ec-8e2e-833db3f71528', '6FB87BA3-D1D5-410F-8556-714D50891A16', 3, 'None', 'None', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f4c47ac1-21a3-416e-bc98-b985419d5a71', '6FB87BA3-D1D5-410F-8556-714D50891A16', 4, 'Record Limit', 'Record Limit', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0ff77690-2ca7-4406-8ae4-07eb2e027d2c', '6FB87BA3-D1D5-410F-8556-714D50891A16', 5, 'Time Limit', 'Time Limit', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 6FB87BA3-D1D5-410F-8556-714D50891A16 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='6FB87BA3-D1D5-410F-8556-714D50891A16';

/* SQL text to sync 5 entity field value row(s) for entity field ID A5657EC4-6A0D-49BD-AE61-27AFA37F7408 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f7608482-442e-49ac-9546-6b4a93855068', 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408', 1, 'ForeignKey', 'ForeignKey', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c451e82d-0c3c-4f04-8ee3-b82415660483', 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408', 2, 'Graph', 'Graph', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2670132e-6798-44bf-b848-452390a41346', 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408', 3, 'Plugin', 'Plugin', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('dd26a401-3860-48ea-9267-da4a6cbc5e3a', 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408', 4, 'Semantic', 'Semantic', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6cfa70f6-3f78-4b98-b530-ecf71d4d20ba', 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408', 5, 'Web', 'Web', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A5657EC4-6A0D-49BD-AE61-27AFA37F7408 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A5657EC4-6A0D-49BD-AE61-27AFA37F7408';

/* SQL text to sync 5 entity field value row(s) for entity field ID F25923BF-34E4-4375-ADEB-2E4043261C14 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2a425c17-2fab-466d-b2c1-e8f10caca229', 'F25923BF-34E4-4375-ADEB-2E4043261C14', 1, 'Confirmed', 'Confirmed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('67b6490a-0f9c-4d94-ba3f-6dcc068e7a1a', 'F25923BF-34E4-4375-ADEB-2E4043261C14', 2, 'Held', 'Held', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('820edf13-e1a2-43d4-92c6-8236a2bf2eec', 'F25923BF-34E4-4375-ADEB-2E4043261C14', 3, 'Internal', 'Internal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('944de799-b055-41a8-ad2c-4fa040daa973', 'F25923BF-34E4-4375-ADEB-2E4043261C14', 4, 'Rejected', 'Rejected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('87ec5236-c382-45d8-85dd-66fa93f1898f', 'F25923BF-34E4-4375-ADEB-2E4043261C14', 5, 'User Confirmed', 'User Confirmed', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID F25923BF-34E4-4375-ADEB-2E4043261C14 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F25923BF-34E4-4375-ADEB-2E4043261C14';

/* SQL text to sync 5 entity field value row(s) for entity field ID 3E576408-C73A-489A-8316-AA55F0D6ED92 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fbc94f53-30cb-4303-bc4d-9f14cce053dc', '3E576408-C73A-489A-8316-AA55F0D6ED92', 1, 'External', 'External', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('03d415b5-4be8-4955-b355-bcc350cbe81c', '3E576408-C73A-489A-8316-AA55F0D6ED92', 2, 'First Person', 'First Person', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a36957d1-f35f-4a9f-ba89-876cc705f984', '3E576408-C73A-489A-8316-AA55F0D6ED92', 3, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b6f5957c-a92b-41bf-9f74-76ce266ba6f8', '3E576408-C73A-489A-8316-AA55F0D6ED92', 4, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('015c2eaa-d8f9-4947-9cea-b5d57353a068', '3E576408-C73A-489A-8316-AA55F0D6ED92', 5, 'Medium', 'Medium', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 3E576408-C73A-489A-8316-AA55F0D6ED92 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3E576408-C73A-489A-8316-AA55F0D6ED92';

/* SQL text to sync 5 entity field value row(s) for entity field ID 1B459A50-E173-4B64-8EE3-CAB182970217 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e4148c4d-6145-497f-9cd9-c42d1dd49e3a', '1B459A50-E173-4B64-8EE3-CAB182970217', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d4d96f67-c4b4-4b38-a60a-a8603a9b0eee', '1B459A50-E173-4B64-8EE3-CAB182970217', 2, 'Completed', 'Completed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3a0d56c0-d020-4bee-90d1-e964fe69f620', '1B459A50-E173-4B64-8EE3-CAB182970217', 3, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('29e02276-4c8f-46e8-8927-b64edd09c3ec', '1B459A50-E173-4B64-8EE3-CAB182970217', 4, 'Joined', 'Joined', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0d2dbf4e-ee27-4774-893c-eb22c19829e3', '1B459A50-E173-4B64-8EE3-CAB182970217', 5, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 1B459A50-E173-4B64-8EE3-CAB182970217 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='1B459A50-E173-4B64-8EE3-CAB182970217';

/* Deterministic search-flag hygiene — clear AllowUserSearchAPI */

         UPDATE [${flyway:defaultSchema}].[Entity]
         SET [AllowUserSearchAPI] = 0
         WHERE [ID] IN (
            SELECT e.[ID]
            FROM [${flyway:defaultSchema}].[Entity] e
            WHERE e.[AllowUserSearchAPI] = 1
              AND e.[AutoUpdateAllowUserSearchAPI] = 1
              AND e.[VirtualEntity] = 0
              AND ISNULL(e.[FullTextSearchEnabled], 0) = 0
              AND e.[SchemaName] NOT IN ('sys','staging')
              AND NOT EXISTS (
               SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] f2
               WHERE f2.[EntityID] = e.[ID]
                 AND f2.[IncludeInUserSearchAPI] = 1
            )
         );


/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Record Digests (One To Many via AgentRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '9abe465e-8cdd-4480-9df5-2a9976b6a265' OR ([EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'AgentRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('9abe465e-8cdd-4480-9df5-2a9976b6a265', '5190AF93-4C39-4429-BDAA-0AEB492A0256', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'AgentRunID', 'One To Many', 1, 1, 26, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Work Queue Topics -> MJ: Record Processes (One To Many via WorkQueueTopicID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'e40d0fa2-4398-4c9f-bd42-c20c28873e79' OR ([EntityID] = 'F4D03836-2513-4E94-9BA4-0CD3D968B849' AND [RelatedEntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND [RelatedEntityJoinField] = 'WorkQueueTopicID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('e40d0fa2-4398-4c9f-bd42-c20c28873e79', 'F4D03836-2513-4E94-9BA4-0CD3D968B849', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'WorkQueueTopicID', 'One To Many', 1, 1, 4, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Work Queue Subscriptions -> MJ: Record Processes (One To Many via WorkQueueSubscriptionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '9a9571c1-e77c-41d8-a4fa-e0f9b0d35ae7' OR ([EntityID] = 'F75584C0-1BB2-4645-AA4C-24D35B43D45A' AND [RelatedEntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND [RelatedEntityJoinField] = 'WorkQueueSubscriptionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('9a9571c1-e77c-41d8-a4fa-e0f9b0d35ae7', 'F75584C0-1BB2-4645-AA4C-24D35B43D45A', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'WorkQueueSubscriptionID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Agents -> MJ: Record Digest Types (One To Many via AgentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '11e8f21a-248f-49f3-9e8b-51d631e9546e' OR ([EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'AgentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('11e8f21a-248f-49f3-9e8b-51d631e9546e', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'AgentID', 'One To Many', 1, 1, 55, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Prompts -> MJ: Record Digest Types (One To Many via PromptID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '7d92facd-b97a-4f5e-9e4a-0058347dd696' OR ([EntityID] = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'PromptID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('7d92facd-b97a-4f5e-9e4a-0058347dd696', '73AD0238-8B56-EF11-991A-6045BDEBA539', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'PromptID', 'One To Many', 1, 1, 32, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Roles -> MJ: Record Digest Types (One To Many via ReaderRoleID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2edce28a-dbde-4a81-be57-bf16a6cb80e3' OR ([EntityID] = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'ReaderRoleID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2edce28a-dbde-4a81-be57-bf16a6cb80e3', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'ReaderRoleID', 'One To Many', 1, 1, 25, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Roles -> MJ: Record Digest Types (One To Many via BuilderRoleID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ae45825c-c4d9-4ab0-afe1-ff13c33376b9' OR ([EntityID] = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'BuilderRoleID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ae45825c-c4d9-4ab0-afe1-ff13c33376b9', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'BuilderRoleID', 'One To Many', 1, 1, 26, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Digest Citations (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd183c62b-4ebe-41b6-8db6-a859cd3e6d0e' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d183c62b-4ebe-41b6-8db6-a859cd3e6d0e', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'SourceEntityID', 'One To Many', 1, 1, 139, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Digest Types (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c6750856-5497-4a57-9980-0309126921e7' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c6750856-5497-4a57-9980-0309126921e7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'EntityID', 'One To Many', 1, 1, 140, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Digests (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '19f6d7a6-f840-453c-a40f-4ed644790295' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('19f6d7a6-f840-453c-a40f-4ed644790295', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'EntityID', 'One To Many', 1, 1, 141, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Entities -> MJ: Process Run Items (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '085f487f-7788-44a7-9071-c55409ea2894' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('085f487f-7788-44a7-9071-c55409ea2894', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '4D0841B0-3387-421C-B236-ABA07CF71474', 'EntityID', 'One To Many', 1, 1, 142, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Digest Type Sources (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd95dfbbc-3122-4381-901f-835ecc1b61eb' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d95dfbbc-3122-4381-901f-835ecc1b61eb', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'SourceEntityID', 'One To Many', 1, 1, 143, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Digest Documents (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f25d16c8-031d-4240-999f-0d9b2bc236eb' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f25d16c8-031d-4240-999f-0d9b2bc236eb', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'EntityID', 'One To Many', 1, 1, 144, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Record Digest Types (One To Many via RunAsUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '9683bbb7-a94d-4871-825a-5fc3538f583b' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityJoinField] = 'RunAsUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('9683bbb7-a94d-4871-825a-5fc3538f583b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'RunAsUserID', 'One To Many', 1, 1, 192, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Record Digests (One To Many via RequestedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '7d469430-1394-461e-b891-eb51a6841a3a' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'RequestedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('7d469430-1394-461e-b891-eb51a6841a3a', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'RequestedByUserID', 'One To Many', 1, 1, 193, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Users -> MJ: Record Digests (One To Many via BuiltAsUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '50a786c0-4747-4fc9-9c47-6c64824e63ed' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'BuiltAsUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('50a786c0-4747-4fc9-9c47-6c64824e63ed', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'BuiltAsUserID', 'One To Many', 1, 1, 194, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Record Digest Requests (One To Many via RequestedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '30fd8d42-446f-4c6d-ba86-753e7b7c035d' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND [RelatedEntityJoinField] = 'RequestedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('30fd8d42-446f-4c6d-ba86-753e7b7c035d', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'RequestedByUserID', 'One To Many', 1, 1, 195, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Record Digest Epoches (One To Many via AdvancedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0a417434-de14-4a2a-86d0-06f1463a0885' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '07E4C260-3592-4E14-9293-D0D22BF22620' AND [RelatedEntityJoinField] = 'AdvancedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0a417434-de14-4a2a-86d0-06f1463a0885', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '07E4C260-3592-4E14-9293-D0D22BF22620', 'AdvancedByUserID', 'One To Many', 1, 1, 196, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Record Processes (One To Many via RunAsUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c8d861b0-00f3-4d55-ab00-d7b4853f4d63' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND [RelatedEntityJoinField] = 'RunAsUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c8d861b0-00f3-4d55-ab00-d7b4853f4d63', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'RunAsUserID', 'One To Many', 1, 1, 197, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Artifacts -> MJ: Record Digest Documents (One To Many via ArtifactID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '98aed597-0fbe-43ee-ab8f-c53af36a248c' OR ([EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND [RelatedEntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityJoinField] = 'ArtifactID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('98aed597-0fbe-43ee-ab8f-c53af36a248c', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'ArtifactID', 'One To Many', 1, 1, 8, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Digest Types -> MJ: Record Digests (One To Many via RecordDigestTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1d14c952-58e5-4c52-95f0-0360fc60a746' OR ([EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'RecordDigestTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1d14c952-58e5-4c52-95f0-0360fc60a746', 'D734F874-B381-47FA-9F8C-8F350F67F303', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'RecordDigestTypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Record Digest Types -> MJ: Record Digest Type Sources (One To Many via RecordDigestTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '88d6de9c-a69e-4048-a4f7-a7bfe5973a3a' OR ([EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND [RelatedEntityJoinField] = 'RecordDigestTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('88d6de9c-a69e-4048-a4f7-a7bfe5973a3a', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'RecordDigestTypeID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Record Digest Types -> MJ: Record Digest Documents (One To Many via RecordDigestTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8c3ac685-833f-4b39-99c6-c6d1f347ad0e' OR ([EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND [RelatedEntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityJoinField] = 'RecordDigestTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8c3ac685-833f-4b39-99c6-c6d1f347ad0e', 'D734F874-B381-47FA-9F8C-8F350F67F303', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'RecordDigestTypeID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Artifacts -> MJ: Record Digest Documents (One To Many via RecordArtifactID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0e0d022a-9d1d-45e7-82b9-a3a14f4b54d8' OR ([EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND [RelatedEntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityJoinField] = 'RecordArtifactID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0e0d022a-9d1d-45e7-82b9-a3a14f4b54d8', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'RecordArtifactID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Digests -> MJ: Record Digest Citations (One To Many via RecordDigestID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8449130e-f360-4cd5-b693-5b77ffa4361a' OR ([EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityID] = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND [RelatedEntityJoinField] = 'RecordDigestID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8449130e-f360-4cd5-b693-5b77ffa4361a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'RecordDigestID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Record Digests -> MJ: Record Digest Requests (One To Many via RecordDigestID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'bc926d6e-ef62-4e7b-9292-5f9c20cbbba7' OR ([EntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND [RelatedEntityJoinField] = 'RecordDigestID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('bc926d6e-ef62-4e7b-9292-5f9c20cbbba7', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'RecordDigestID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Process Runs -> MJ: Process Schedule States (One To Many via ProcessRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2a567e82-ac98-4f78-a8c5-1f9e49011dff' OR ([EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND [RelatedEntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND [RelatedEntityJoinField] = 'ProcessRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2a567e82-ac98-4f78-a8c5-1f9e49011dff', '9989A9A4-5546-4552-A765-B27EE399BFEA', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'ProcessRunID', 'One To Many', 1, 1, 6, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Process Runs -> MJ: Record Digests (One To Many via ProcessRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '269b0501-f1b4-4723-8f97-2c76344b317f' OR ([EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'ProcessRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('269b0501-f1b4-4723-8f97-2c76344b317f', '9989A9A4-5546-4552-A765-B27EE399BFEA', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ProcessRunID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Process Runs -> MJ: Process Run Items (One To Many via ProcessRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '7c317633-5a69-4470-8253-dc619b318132' OR ([EntityID] = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND [RelatedEntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND [RelatedEntityJoinField] = 'ProcessRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('7c317633-5a69-4470-8253-dc619b318132', '9989A9A4-5546-4552-A765-B27EE399BFEA', '4D0841B0-3387-421C-B236-ABA07CF71474', 'ProcessRunID', 'One To Many', 1, 1, 8, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Artifact Versions -> MJ: Record Digests (One To Many via ArtifactVersionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2c996730-6c3f-4f37-8930-5b948a22caa8' OR ([EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'ArtifactVersionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2c996730-6c3f-4f37-8930-5b948a22caa8', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ArtifactVersionID', 'One To Many', 1, 1, 11, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Artifact Versions -> MJ: Record Digest Documents (One To Many via LatestArtifactVersionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '617ec422-a326-426e-a05e-fadaf0e32461' OR ([EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND [RelatedEntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityJoinField] = 'LatestArtifactVersionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('617ec422-a326-426e-a05e-fadaf0e32461', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'LatestArtifactVersionID', 'One To Many', 1, 1, 12, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Processes -> MJ: Process Schedule States (One To Many via RecordProcessID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '5fc6975c-22cd-4bd9-9265-e64f2784935d' OR ([EntityID] = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND [RelatedEntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND [RelatedEntityJoinField] = 'RecordProcessID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('5fc6975c-22cd-4bd9-9265-e64f2784935d', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'RecordProcessID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Digest Documents -> MJ: Record Digests (One To Many via DocumentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd0c9dcb0-9a03-4755-a87d-7c0da86c1d37' OR ([EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityID] = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND [RelatedEntityJoinField] = 'DocumentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d0c9dcb0-9a03-4755-a87d-7c0da86c1d37', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'DocumentID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Record Digest Documents -> MJ: Record Digest Requests (One To Many via DocumentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '504f4f38-31a4-4674-84c9-1474706ab07b' OR ([EntityID] = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND [RelatedEntityID] = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND [RelatedEntityJoinField] = 'DocumentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('504f4f38-31a4-4674-84c9-1474706ab07b', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'DocumentID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;

/* spCreate SQL for MJ: AI Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Actions
-- Item: spCreateAIAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Process Run Details */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunDetail] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for ProcessRunItem */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ProcessRunID in table ProcessRunItem
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRunItem_ProcessRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRunItem]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRunItem]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProcessRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRunItem_ProcessRunID ON [${flyway:defaultSchema}].[ProcessRunItem] ([ProcessRunID]);

-- Index for foreign key EntityID in table ProcessRunItem
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRunItem_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRunItem]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRunItem]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRunItem_EntityID ON [${flyway:defaultSchema}].[ProcessRunItem] ([EntityID]);

/* Base View SQL for MJ: Process Run Items */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: vwProcessRunItems
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Run Items
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ProcessRunItem
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProcessRunItems]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProcessRunItems];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProcessRunItems]
AS
SELECT
    p.*,
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[ProcessRunItem] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [p].[EntityID] = MJEntity_EntityID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessRunItems] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Process Run Items */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: Permissions for vwProcessRunItems
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessRunItems] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Process Run Items */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: spCreateProcessRunItem
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ProcessRunItem
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProcessRunItem]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProcessRunItem];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProcessRunItem]
    @ID uniqueidentifier = NULL,
    @ProcessRunID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(450),
    @Sequence int = NULL,
    @LogicalItemKey nvarchar(200),
    @Status nvarchar(25) = NULL,
    @AttemptCount int = NULL,
    @WorkerID_Clear bit = 0,
    @WorkerID nvarchar(150) = NULL,
    @LeaseToken_Clear bit = 0,
    @LeaseToken nvarchar(128) = NULL,
    @LeaseExpiresAt_Clear bit = 0,
    @LeaseExpiresAt datetimeoffset = NULL,
    @FencedGeneration bigint = NULL,
    @ReservedCostUSD decimal(18, 6) = NULL,
    @SettledCostUSD decimal(18, 6) = NULL,
    @SourceHash_Clear bit = 0,
    @SourceHash nvarchar(64) = NULL,
    @ResultPayloadJSON_Clear bit = 0,
    @ResultPayloadJSON nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ProcessRunItem]
            (
                [ID],
                [ProcessRunID],
                [EntityID],
                [RecordID],
                [Sequence],
                [LogicalItemKey],
                [Status],
                [AttemptCount],
                [WorkerID],
                [LeaseToken],
                [LeaseExpiresAt],
                [FencedGeneration],
                [ReservedCostUSD],
                [SettledCostUSD],
                [SourceHash],
                [ResultPayloadJSON],
                [ErrorMessage],
                [StartedAt],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ProcessRunID,
                @EntityID,
                @RecordID,
                ISNULL(@Sequence, 0),
                @LogicalItemKey,
                ISNULL(@Status, 'Queued'),
                ISNULL(@AttemptCount, 0),
                CASE WHEN @WorkerID_Clear = 1 THEN NULL ELSE ISNULL(@WorkerID, NULL) END,
                CASE WHEN @LeaseToken_Clear = 1 THEN NULL ELSE ISNULL(@LeaseToken, NULL) END,
                CASE WHEN @LeaseExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@LeaseExpiresAt, NULL) END,
                ISNULL(@FencedGeneration, 1),
                ISNULL(@ReservedCostUSD, 0),
                ISNULL(@SettledCostUSD, 0),
                CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, NULL) END,
                CASE WHEN @ResultPayloadJSON_Clear = 1 THEN NULL ELSE ISNULL(@ResultPayloadJSON, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ProcessRunItem]
            (
                [ProcessRunID],
                [EntityID],
                [RecordID],
                [Sequence],
                [LogicalItemKey],
                [Status],
                [AttemptCount],
                [WorkerID],
                [LeaseToken],
                [LeaseExpiresAt],
                [FencedGeneration],
                [ReservedCostUSD],
                [SettledCostUSD],
                [SourceHash],
                [ResultPayloadJSON],
                [ErrorMessage],
                [StartedAt],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ProcessRunID,
                @EntityID,
                @RecordID,
                ISNULL(@Sequence, 0),
                @LogicalItemKey,
                ISNULL(@Status, 'Queued'),
                ISNULL(@AttemptCount, 0),
                CASE WHEN @WorkerID_Clear = 1 THEN NULL ELSE ISNULL(@WorkerID, NULL) END,
                CASE WHEN @LeaseToken_Clear = 1 THEN NULL ELSE ISNULL(@LeaseToken, NULL) END,
                CASE WHEN @LeaseExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@LeaseExpiresAt, NULL) END,
                ISNULL(@FencedGeneration, 1),
                ISNULL(@ReservedCostUSD, 0),
                ISNULL(@SettledCostUSD, 0),
                CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, NULL) END,
                CASE WHEN @ResultPayloadJSON_Clear = 1 THEN NULL ELSE ISNULL(@ResultPayloadJSON, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProcessRunItems] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunItem] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Process Run Items */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRunItem] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Process Run Items */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: spUpdateProcessRunItem
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ProcessRunItem
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProcessRunItem]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessRunItem];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessRunItem]
    @ID uniqueidentifier,
    @ProcessRunID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(450) = NULL,
    @Sequence int = NULL,
    @LogicalItemKey nvarchar(200) = NULL,
    @Status nvarchar(25) = NULL,
    @AttemptCount int = NULL,
    @WorkerID_Clear bit = 0,
    @WorkerID nvarchar(150) = NULL,
    @LeaseToken_Clear bit = 0,
    @LeaseToken nvarchar(128) = NULL,
    @LeaseExpiresAt_Clear bit = 0,
    @LeaseExpiresAt datetimeoffset = NULL,
    @FencedGeneration bigint = NULL,
    @ReservedCostUSD decimal(18, 6) = NULL,
    @SettledCostUSD decimal(18, 6) = NULL,
    @SourceHash_Clear bit = 0,
    @SourceHash nvarchar(64) = NULL,
    @ResultPayloadJSON_Clear bit = 0,
    @ResultPayloadJSON nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ProcessRunItem]
    SET
        [ProcessRunID] = ISNULL(@ProcessRunID, [ProcessRunID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [LogicalItemKey] = ISNULL(@LogicalItemKey, [LogicalItemKey]),
        [Status] = ISNULL(@Status, [Status]),
        [AttemptCount] = ISNULL(@AttemptCount, [AttemptCount]),
        [WorkerID] = CASE WHEN @WorkerID_Clear = 1 THEN NULL ELSE ISNULL(@WorkerID, [WorkerID]) END,
        [LeaseToken] = CASE WHEN @LeaseToken_Clear = 1 THEN NULL ELSE ISNULL(@LeaseToken, [LeaseToken]) END,
        [LeaseExpiresAt] = CASE WHEN @LeaseExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@LeaseExpiresAt, [LeaseExpiresAt]) END,
        [FencedGeneration] = ISNULL(@FencedGeneration, [FencedGeneration]),
        [ReservedCostUSD] = ISNULL(@ReservedCostUSD, [ReservedCostUSD]),
        [SettledCostUSD] = ISNULL(@SettledCostUSD, [SettledCostUSD]),
        [SourceHash] = CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, [SourceHash]) END,
        [ResultPayloadJSON] = CASE WHEN @ResultPayloadJSON_Clear = 1 THEN NULL ELSE ISNULL(@ResultPayloadJSON, [ResultPayloadJSON]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [StartedAt] = CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, [StartedAt]) END,
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProcessRunItems] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProcessRunItems]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRunItem] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Process Run Items */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRunItem] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Process Run Items */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Run Items
-- Item: spDeleteProcessRunItem
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ProcessRunItem
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProcessRunItem]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessRunItem];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessRunItem]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ProcessRunItem]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRunItem] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Process Run Items */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRunItem] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for ProcessRun */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key RecordProcessID in table ProcessRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRun_RecordProcessID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordProcessID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRun_RecordProcessID ON [${flyway:defaultSchema}].[ProcessRun] ([RecordProcessID]);

-- Index for foreign key EntityID in table ProcessRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRun_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRun_EntityID ON [${flyway:defaultSchema}].[ProcessRun] ([EntityID]);

-- Index for foreign key ScheduledJobRunID in table ProcessRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRun_ScheduledJobRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRun_ScheduledJobRunID ON [${flyway:defaultSchema}].[ProcessRun] ([ScheduledJobRunID]);

-- Index for foreign key StartedByUserID in table ProcessRun
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessRun_StartedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessRun]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'StartedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessRun_StartedByUserID ON [${flyway:defaultSchema}].[ProcessRun] ([StartedByUserID]);

/* Base View SQL for MJ: Process Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: vwProcessRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Runs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ProcessRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProcessRuns]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProcessRuns];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProcessRuns]
AS
SELECT
    p.*,
    MJRecordProcess_RecordProcessID.[Name] AS [RecordProcess],
    MJEntity_EntityID.[Name] AS [Entity],
    MJScheduledJobRun_ScheduledJobRunID.[ScheduledJob] AS [ScheduledJobRun],
    MJUser_StartedByUserID.[Name] AS [StartedByUser]
FROM
    [${flyway:defaultSchema}].[ProcessRun] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordProcess] AS MJRecordProcess_RecordProcessID
  ON
    [p].[RecordProcessID] = MJRecordProcess_RecordProcessID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [p].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwScheduledJobRuns] AS MJScheduledJobRun_ScheduledJobRunID
  ON
    [p].[ScheduledJobRunID] = MJScheduledJobRun_ScheduledJobRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_StartedByUserID
  ON
    [p].[StartedByUserID] = MJUser_StartedByUserID.[ID]
GO

REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Process Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: Permissions for vwProcessRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Process Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: spCreateProcessRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ProcessRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProcessRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProcessRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProcessRun]
    @ID uniqueidentifier = NULL,
    @RecordProcessID_Clear bit = 0,
    @RecordProcessID uniqueidentifier = NULL,
    @EntityID_Clear bit = 0,
    @EntityID uniqueidentifier = NULL,
    @TriggeredBy nvarchar(20),
    @SourceType nvarchar(20),
    @SourceID_Clear bit = 0,
    @SourceID uniqueidentifier = NULL,
    @SourceFilter_Clear bit = 0,
    @SourceFilter nvarchar(MAX) = NULL,
    @ScheduledJobRunID_Clear bit = 0,
    @ScheduledJobRunID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @StartTime_Clear bit = 0,
    @StartTime datetimeoffset = NULL,
    @EndTime_Clear bit = 0,
    @EndTime datetimeoffset = NULL,
    @TotalItemCount_Clear bit = 0,
    @TotalItemCount int = NULL,
    @ProcessedItems int = NULL,
    @SuccessCount int = NULL,
    @ErrorCount int = NULL,
    @SkippedCount int = NULL,
    @LastProcessedOffset_Clear bit = 0,
    @LastProcessedOffset int = NULL,
    @LastProcessedKey_Clear bit = 0,
    @LastProcessedKey nvarchar(450) = NULL,
    @BatchSize_Clear bit = 0,
    @BatchSize int = NULL,
    @CancellationRequested bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedByUserID_Clear bit = 0,
    @StartedByUserID uniqueidentifier = NULL,
    @DryRun bit = NULL,
    @ResultSummary_Clear bit = 0,
    @ResultSummary nvarchar(MAX) = NULL,
    @ControlIntent nvarchar(20) = NULL,
    @ControlGeneration bigint = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @CostCapUSD_Clear bit = 0,
    @CostCapUSD decimal(18, 6) = NULL,
    @ReservedCostUSD decimal(18, 6) = NULL,
    @SettledCostUSD decimal(18, 6) = NULL,
    @UnchangedSkippedCount int = NULL,
    @ReviewHoldCount int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ProcessRun]
            (
                [ID],
                [RecordProcessID],
                [EntityID],
                [TriggeredBy],
                [SourceType],
                [SourceID],
                [SourceFilter],
                [ScheduledJobRunID],
                [Status],
                [StartTime],
                [EndTime],
                [TotalItemCount],
                [ProcessedItems],
                [SuccessCount],
                [ErrorCount],
                [SkippedCount],
                [LastProcessedOffset],
                [LastProcessedKey],
                [BatchSize],
                [CancellationRequested],
                [Configuration],
                [ErrorMessage],
                [StartedByUserID],
                [DryRun],
                [ResultSummary],
                [ControlIntent],
                [ControlGeneration],
                [ExecutionMode],
                [CostCapUSD],
                [ReservedCostUSD],
                [SettledCostUSD],
                [UnchangedSkippedCount],
                [ReviewHoldCount]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @RecordProcessID_Clear = 1 THEN NULL ELSE ISNULL(@RecordProcessID, NULL) END,
                CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, NULL) END,
                @TriggeredBy,
                @SourceType,
                CASE WHEN @SourceID_Clear = 1 THEN NULL ELSE ISNULL(@SourceID, NULL) END,
                CASE WHEN @SourceFilter_Clear = 1 THEN NULL ELSE ISNULL(@SourceFilter, NULL) END,
                CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @StartTime_Clear = 1 THEN NULL ELSE ISNULL(@StartTime, NULL) END,
                CASE WHEN @EndTime_Clear = 1 THEN NULL ELSE ISNULL(@EndTime, NULL) END,
                CASE WHEN @TotalItemCount_Clear = 1 THEN NULL ELSE ISNULL(@TotalItemCount, NULL) END,
                ISNULL(@ProcessedItems, 0),
                ISNULL(@SuccessCount, 0),
                ISNULL(@ErrorCount, 0),
                ISNULL(@SkippedCount, 0),
                CASE WHEN @LastProcessedOffset_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedOffset, NULL) END,
                CASE WHEN @LastProcessedKey_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedKey, NULL) END,
                CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, NULL) END,
                ISNULL(@CancellationRequested, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@StartedByUserID, NULL) END,
                ISNULL(@DryRun, 0),
                CASE WHEN @ResultSummary_Clear = 1 THEN NULL ELSE ISNULL(@ResultSummary, NULL) END,
                ISNULL(@ControlIntent, 'None'),
                ISNULL(@ControlGeneration, 1),
                ISNULL(@ExecutionMode, 'InMemory'),
                CASE WHEN @CostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostCapUSD, NULL) END,
                ISNULL(@ReservedCostUSD, 0),
                ISNULL(@SettledCostUSD, 0),
                ISNULL(@UnchangedSkippedCount, 0),
                ISNULL(@ReviewHoldCount, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ProcessRun]
            (
                [RecordProcessID],
                [EntityID],
                [TriggeredBy],
                [SourceType],
                [SourceID],
                [SourceFilter],
                [ScheduledJobRunID],
                [Status],
                [StartTime],
                [EndTime],
                [TotalItemCount],
                [ProcessedItems],
                [SuccessCount],
                [ErrorCount],
                [SkippedCount],
                [LastProcessedOffset],
                [LastProcessedKey],
                [BatchSize],
                [CancellationRequested],
                [Configuration],
                [ErrorMessage],
                [StartedByUserID],
                [DryRun],
                [ResultSummary],
                [ControlIntent],
                [ControlGeneration],
                [ExecutionMode],
                [CostCapUSD],
                [ReservedCostUSD],
                [SettledCostUSD],
                [UnchangedSkippedCount],
                [ReviewHoldCount]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @RecordProcessID_Clear = 1 THEN NULL ELSE ISNULL(@RecordProcessID, NULL) END,
                CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, NULL) END,
                @TriggeredBy,
                @SourceType,
                CASE WHEN @SourceID_Clear = 1 THEN NULL ELSE ISNULL(@SourceID, NULL) END,
                CASE WHEN @SourceFilter_Clear = 1 THEN NULL ELSE ISNULL(@SourceFilter, NULL) END,
                CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @StartTime_Clear = 1 THEN NULL ELSE ISNULL(@StartTime, NULL) END,
                CASE WHEN @EndTime_Clear = 1 THEN NULL ELSE ISNULL(@EndTime, NULL) END,
                CASE WHEN @TotalItemCount_Clear = 1 THEN NULL ELSE ISNULL(@TotalItemCount, NULL) END,
                ISNULL(@ProcessedItems, 0),
                ISNULL(@SuccessCount, 0),
                ISNULL(@ErrorCount, 0),
                ISNULL(@SkippedCount, 0),
                CASE WHEN @LastProcessedOffset_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedOffset, NULL) END,
                CASE WHEN @LastProcessedKey_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedKey, NULL) END,
                CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, NULL) END,
                ISNULL(@CancellationRequested, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@StartedByUserID, NULL) END,
                ISNULL(@DryRun, 0),
                CASE WHEN @ResultSummary_Clear = 1 THEN NULL ELSE ISNULL(@ResultSummary, NULL) END,
                ISNULL(@ControlIntent, 'None'),
                ISNULL(@ControlGeneration, 1),
                ISNULL(@ExecutionMode, 'InMemory'),
                CASE WHEN @CostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostCapUSD, NULL) END,
                ISNULL(@ReservedCostUSD, 0),
                ISNULL(@SettledCostUSD, 0),
                ISNULL(@UnchangedSkippedCount, 0),
                ISNULL(@ReviewHoldCount, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProcessRuns] WHERE [ID] = @__mj_InsertedID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Process Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessRun] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Process Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: spUpdateProcessRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ProcessRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProcessRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessRun]
    @ID uniqueidentifier,
    @RecordProcessID_Clear bit = 0,
    @RecordProcessID uniqueidentifier = NULL,
    @EntityID_Clear bit = 0,
    @EntityID uniqueidentifier = NULL,
    @TriggeredBy nvarchar(20) = NULL,
    @SourceType nvarchar(20) = NULL,
    @SourceID_Clear bit = 0,
    @SourceID uniqueidentifier = NULL,
    @SourceFilter_Clear bit = 0,
    @SourceFilter nvarchar(MAX) = NULL,
    @ScheduledJobRunID_Clear bit = 0,
    @ScheduledJobRunID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @StartTime_Clear bit = 0,
    @StartTime datetimeoffset = NULL,
    @EndTime_Clear bit = 0,
    @EndTime datetimeoffset = NULL,
    @TotalItemCount_Clear bit = 0,
    @TotalItemCount int = NULL,
    @ProcessedItems int = NULL,
    @SuccessCount int = NULL,
    @ErrorCount int = NULL,
    @SkippedCount int = NULL,
    @LastProcessedOffset_Clear bit = 0,
    @LastProcessedOffset int = NULL,
    @LastProcessedKey_Clear bit = 0,
    @LastProcessedKey nvarchar(450) = NULL,
    @BatchSize_Clear bit = 0,
    @BatchSize int = NULL,
    @CancellationRequested bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedByUserID_Clear bit = 0,
    @StartedByUserID uniqueidentifier = NULL,
    @DryRun bit = NULL,
    @ResultSummary_Clear bit = 0,
    @ResultSummary nvarchar(MAX) = NULL,
    @ControlIntent nvarchar(20) = NULL,
    @ControlGeneration bigint = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @CostCapUSD_Clear bit = 0,
    @CostCapUSD decimal(18, 6) = NULL,
    @ReservedCostUSD decimal(18, 6) = NULL,
    @SettledCostUSD decimal(18, 6) = NULL,
    @UnchangedSkippedCount int = NULL,
    @ReviewHoldCount int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ProcessRun]
    SET
        [RecordProcessID] = CASE WHEN @RecordProcessID_Clear = 1 THEN NULL ELSE ISNULL(@RecordProcessID, [RecordProcessID]) END,
        [EntityID] = CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, [EntityID]) END,
        [TriggeredBy] = ISNULL(@TriggeredBy, [TriggeredBy]),
        [SourceType] = ISNULL(@SourceType, [SourceType]),
        [SourceID] = CASE WHEN @SourceID_Clear = 1 THEN NULL ELSE ISNULL(@SourceID, [SourceID]) END,
        [SourceFilter] = CASE WHEN @SourceFilter_Clear = 1 THEN NULL ELSE ISNULL(@SourceFilter, [SourceFilter]) END,
        [ScheduledJobRunID] = CASE WHEN @ScheduledJobRunID_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledJobRunID, [ScheduledJobRunID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [StartTime] = CASE WHEN @StartTime_Clear = 1 THEN NULL ELSE ISNULL(@StartTime, [StartTime]) END,
        [EndTime] = CASE WHEN @EndTime_Clear = 1 THEN NULL ELSE ISNULL(@EndTime, [EndTime]) END,
        [TotalItemCount] = CASE WHEN @TotalItemCount_Clear = 1 THEN NULL ELSE ISNULL(@TotalItemCount, [TotalItemCount]) END,
        [ProcessedItems] = ISNULL(@ProcessedItems, [ProcessedItems]),
        [SuccessCount] = ISNULL(@SuccessCount, [SuccessCount]),
        [ErrorCount] = ISNULL(@ErrorCount, [ErrorCount]),
        [SkippedCount] = ISNULL(@SkippedCount, [SkippedCount]),
        [LastProcessedOffset] = CASE WHEN @LastProcessedOffset_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedOffset, [LastProcessedOffset]) END,
        [LastProcessedKey] = CASE WHEN @LastProcessedKey_Clear = 1 THEN NULL ELSE ISNULL(@LastProcessedKey, [LastProcessedKey]) END,
        [BatchSize] = CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, [BatchSize]) END,
        [CancellationRequested] = ISNULL(@CancellationRequested, [CancellationRequested]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [StartedByUserID] = CASE WHEN @StartedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@StartedByUserID, [StartedByUserID]) END,
        [DryRun] = ISNULL(@DryRun, [DryRun]),
        [ResultSummary] = CASE WHEN @ResultSummary_Clear = 1 THEN NULL ELSE ISNULL(@ResultSummary, [ResultSummary]) END,
        [ControlIntent] = ISNULL(@ControlIntent, [ControlIntent]),
        [ControlGeneration] = ISNULL(@ControlGeneration, [ControlGeneration]),
        [ExecutionMode] = ISNULL(@ExecutionMode, [ExecutionMode]),
        [CostCapUSD] = CASE WHEN @CostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostCapUSD, [CostCapUSD]) END,
        [ReservedCostUSD] = ISNULL(@ReservedCostUSD, [ReservedCostUSD]),
        [SettledCostUSD] = ISNULL(@SettledCostUSD, [SettledCostUSD]),
        [UnchangedSkippedCount] = ISNULL(@UnchangedSkippedCount, [UnchangedSkippedCount]),
        [ReviewHoldCount] = ISNULL(@ReviewHoldCount, [ReviewHoldCount]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProcessRuns] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProcessRuns]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Process Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessRun] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Process Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Runs
-- Item: spDeleteProcessRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ProcessRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProcessRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ProcessRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Process Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProcessRun] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 193FE93D-0B4B-4B27-9AD9-AC3ECAE71F5E */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='193FE93D-0B4B-4B27-9AD9-AC3ECAE71F5E', @RelatedEntityNameFieldMap='RecordProcess';

/* Index for Foreign Keys for ProcessScheduleState */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key RecordProcessID in table ProcessScheduleState
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessScheduleState_RecordProcessID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessScheduleState]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessScheduleState]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordProcessID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessScheduleState_RecordProcessID ON [${flyway:defaultSchema}].[ProcessScheduleState] ([RecordProcessID]);

-- Index for foreign key ProcessRunID in table ProcessScheduleState
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProcessScheduleState_ProcessRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessScheduleState]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProcessScheduleState]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProcessRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProcessScheduleState_ProcessRunID ON [${flyway:defaultSchema}].[ProcessScheduleState] ([ProcessRunID]);

/* Base View SQL for MJ: Process Schedule States */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: vwProcessScheduleStates
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Schedule States
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ProcessScheduleState
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProcessScheduleStates]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProcessScheduleStates];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProcessScheduleStates]
AS
SELECT
    p.*,
    MJRecordProcess_RecordProcessID.[Name] AS [RecordProcess]
FROM
    [${flyway:defaultSchema}].[ProcessScheduleState] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordProcess] AS MJRecordProcess_RecordProcessID
  ON
    [p].[RecordProcessID] = MJRecordProcess_RecordProcessID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessScheduleStates] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Process Schedule States */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: Permissions for vwProcessScheduleStates
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwProcessScheduleStates] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Process Schedule States */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: spCreateProcessScheduleState
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ProcessScheduleState
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProcessScheduleState]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProcessScheduleState];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProcessScheduleState]
    @ID uniqueidentifier = NULL,
    @RecordProcessID uniqueidentifier,
    @PeriodKey nvarchar(40),
    @SlotIndex int = NULL,
    @SlotCount int = NULL,
    @Timezone nvarchar(100) = NULL,
    @OccurrenceKey nvarchar(150),
    @ProcessRunID_Clear bit = 0,
    @ProcessRunID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @ScheduledForAt datetimeoffset,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @PlannedRecordCount int = NULL,
    @ProcessedRecordCount int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ProcessScheduleState]
            (
                [ID],
                [RecordProcessID],
                [PeriodKey],
                [SlotIndex],
                [SlotCount],
                [Timezone],
                [OccurrenceKey],
                [ProcessRunID],
                [Status],
                [ScheduledForAt],
                [CompletedAt],
                [PlannedRecordCount],
                [ProcessedRecordCount]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RecordProcessID,
                @PeriodKey,
                ISNULL(@SlotIndex, 0),
                ISNULL(@SlotCount, 1),
                ISNULL(@Timezone, 'UTC'),
                @OccurrenceKey,
                CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, NULL) END,
                ISNULL(@Status, 'Scheduled'),
                @ScheduledForAt,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                ISNULL(@PlannedRecordCount, 0),
                ISNULL(@ProcessedRecordCount, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ProcessScheduleState]
            (
                [RecordProcessID],
                [PeriodKey],
                [SlotIndex],
                [SlotCount],
                [Timezone],
                [OccurrenceKey],
                [ProcessRunID],
                [Status],
                [ScheduledForAt],
                [CompletedAt],
                [PlannedRecordCount],
                [ProcessedRecordCount]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RecordProcessID,
                @PeriodKey,
                ISNULL(@SlotIndex, 0),
                ISNULL(@SlotCount, 1),
                ISNULL(@Timezone, 'UTC'),
                @OccurrenceKey,
                CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, NULL) END,
                ISNULL(@Status, 'Scheduled'),
                @ScheduledForAt,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                ISNULL(@PlannedRecordCount, 0),
                ISNULL(@ProcessedRecordCount, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProcessScheduleStates] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessScheduleState] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Process Schedule States */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProcessScheduleState] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Process Schedule States */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: spUpdateProcessScheduleState
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ProcessScheduleState
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProcessScheduleState]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessScheduleState];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProcessScheduleState]
    @ID uniqueidentifier,
    @RecordProcessID uniqueidentifier = NULL,
    @PeriodKey nvarchar(40) = NULL,
    @SlotIndex int = NULL,
    @SlotCount int = NULL,
    @Timezone nvarchar(100) = NULL,
    @OccurrenceKey nvarchar(150) = NULL,
    @ProcessRunID_Clear bit = 0,
    @ProcessRunID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @ScheduledForAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @PlannedRecordCount int = NULL,
    @ProcessedRecordCount int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ProcessScheduleState]
    SET
        [RecordProcessID] = ISNULL(@RecordProcessID, [RecordProcessID]),
        [PeriodKey] = ISNULL(@PeriodKey, [PeriodKey]),
        [SlotIndex] = ISNULL(@SlotIndex, [SlotIndex]),
        [SlotCount] = ISNULL(@SlotCount, [SlotCount]),
        [Timezone] = ISNULL(@Timezone, [Timezone]),
        [OccurrenceKey] = ISNULL(@OccurrenceKey, [OccurrenceKey]),
        [ProcessRunID] = CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, [ProcessRunID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [ScheduledForAt] = ISNULL(@ScheduledForAt, [ScheduledForAt]),
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [PlannedRecordCount] = ISNULL(@PlannedRecordCount, [PlannedRecordCount]),
        [ProcessedRecordCount] = ISNULL(@ProcessedRecordCount, [ProcessedRecordCount]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProcessScheduleStates] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProcessScheduleStates]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessScheduleState] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Process Schedule States */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProcessScheduleState] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Process Schedule States */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Process Schedule States
-- Item: spDeleteProcessScheduleState
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ProcessScheduleState
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProcessScheduleState]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessScheduleState];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProcessScheduleState]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ProcessScheduleState]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digest Citations */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestCitations]
AS
SELECT
    r.*,
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[RecordDigestCitation] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [r].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestCitation]
    @ID uniqueidentifier = NULL,
    @RecordDigestID uniqueidentifier,
    @ClaimNumber int,
    @Sequence int = NULL,
    @SourceKey nvarchar(150),
    @SourceKind nvarchar(30),
    @OwnerApp nvarchar(150) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(450) = NULL,
    @SourceURI_Clear bit = 0,
    @SourceURI nvarchar(2000) = NULL,
    @EvidenceLocator_Clear bit = 0,
    @EvidenceLocator nvarchar(500) = NULL,
    @EvidenceFingerprint nvarchar(64),
    @ClaimText nvarchar(MAX),
    @ExcerptText nvarchar(MAX),
    @SourceDate_Clear bit = 0,
    @SourceDate datetimeoffset = NULL,
    @ObservedAt datetimeoffset = NULL,
    @IdentityStatus nvarchar(30) = NULL,
    @ConfidenceScore decimal(5, 4) = NULL,
    @TrustTier nvarchar(20) = NULL,
    @AccessRuleLabel_Clear bit = 0,
    @AccessRuleLabel nvarchar(255) = NULL,
    @ConflictDisposition_Clear bit = 0,
    @ConflictDisposition nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestCitation]
            (
                [ID],
                [RecordDigestID],
                [ClaimNumber],
                [Sequence],
                [SourceKey],
                [SourceKind],
                [OwnerApp],
                [SourceEntityID],
                [SourceRecordID],
                [SourceURI],
                [EvidenceLocator],
                [EvidenceFingerprint],
                [ClaimText],
                [ExcerptText],
                [SourceDate],
                [ObservedAt],
                [IdentityStatus],
                [ConfidenceScore],
                [TrustTier],
                [AccessRuleLabel],
                [ConflictDisposition]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RecordDigestID,
                @ClaimNumber,
                ISNULL(@Sequence, 1),
                @SourceKey,
                @SourceKind,
                ISNULL(@OwnerApp, 'MJ Core'),
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END,
                CASE WHEN @SourceURI_Clear = 1 THEN NULL ELSE ISNULL(@SourceURI, NULL) END,
                CASE WHEN @EvidenceLocator_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceLocator, NULL) END,
                @EvidenceFingerprint,
                @ClaimText,
                @ExcerptText,
                CASE WHEN @SourceDate_Clear = 1 THEN NULL ELSE ISNULL(@SourceDate, NULL) END,
                ISNULL(@ObservedAt, getutcdate()),
                ISNULL(@IdentityStatus, 'Confirmed'),
                ISNULL(@ConfidenceScore, 1.0000),
                ISNULL(@TrustTier, 'High'),
                CASE WHEN @AccessRuleLabel_Clear = 1 THEN NULL ELSE ISNULL(@AccessRuleLabel, NULL) END,
                CASE WHEN @ConflictDisposition_Clear = 1 THEN NULL ELSE ISNULL(@ConflictDisposition, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestCitation]
            (
                [RecordDigestID],
                [ClaimNumber],
                [Sequence],
                [SourceKey],
                [SourceKind],
                [OwnerApp],
                [SourceEntityID],
                [SourceRecordID],
                [SourceURI],
                [EvidenceLocator],
                [EvidenceFingerprint],
                [ClaimText],
                [ExcerptText],
                [SourceDate],
                [ObservedAt],
                [IdentityStatus],
                [ConfidenceScore],
                [TrustTier],
                [AccessRuleLabel],
                [ConflictDisposition]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RecordDigestID,
                @ClaimNumber,
                ISNULL(@Sequence, 1),
                @SourceKey,
                @SourceKind,
                ISNULL(@OwnerApp, 'MJ Core'),
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END,
                CASE WHEN @SourceURI_Clear = 1 THEN NULL ELSE ISNULL(@SourceURI, NULL) END,
                CASE WHEN @EvidenceLocator_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceLocator, NULL) END,
                @EvidenceFingerprint,
                @ClaimText,
                @ExcerptText,
                CASE WHEN @SourceDate_Clear = 1 THEN NULL ELSE ISNULL(@SourceDate, NULL) END,
                ISNULL(@ObservedAt, getutcdate()),
                ISNULL(@IdentityStatus, 'Confirmed'),
                ISNULL(@ConfidenceScore, 1.0000),
                ISNULL(@TrustTier, 'High'),
                CASE WHEN @AccessRuleLabel_Clear = 1 THEN NULL ELSE ISNULL(@AccessRuleLabel, NULL) END,
                CASE WHEN @ConflictDisposition_Clear = 1 THEN NULL ELSE ISNULL(@ConflictDisposition, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestCitations] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestCitation]
    @ID uniqueidentifier,
    @RecordDigestID uniqueidentifier = NULL,
    @ClaimNumber int = NULL,
    @Sequence int = NULL,
    @SourceKey nvarchar(150) = NULL,
    @SourceKind nvarchar(30) = NULL,
    @OwnerApp nvarchar(150) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(450) = NULL,
    @SourceURI_Clear bit = 0,
    @SourceURI nvarchar(2000) = NULL,
    @EvidenceLocator_Clear bit = 0,
    @EvidenceLocator nvarchar(500) = NULL,
    @EvidenceFingerprint nvarchar(64) = NULL,
    @ClaimText nvarchar(MAX) = NULL,
    @ExcerptText nvarchar(MAX) = NULL,
    @SourceDate_Clear bit = 0,
    @SourceDate datetimeoffset = NULL,
    @ObservedAt datetimeoffset = NULL,
    @IdentityStatus nvarchar(30) = NULL,
    @ConfidenceScore decimal(5, 4) = NULL,
    @TrustTier nvarchar(20) = NULL,
    @AccessRuleLabel_Clear bit = 0,
    @AccessRuleLabel nvarchar(255) = NULL,
    @ConflictDisposition_Clear bit = 0,
    @ConflictDisposition nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestCitation]
    SET
        [RecordDigestID] = ISNULL(@RecordDigestID, [RecordDigestID]),
        [ClaimNumber] = ISNULL(@ClaimNumber, [ClaimNumber]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [SourceKey] = ISNULL(@SourceKey, [SourceKey]),
        [SourceKind] = ISNULL(@SourceKind, [SourceKind]),
        [OwnerApp] = ISNULL(@OwnerApp, [OwnerApp]),
        [SourceEntityID] = CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, [SourceEntityID]) END,
        [SourceRecordID] = CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, [SourceRecordID]) END,
        [SourceURI] = CASE WHEN @SourceURI_Clear = 1 THEN NULL ELSE ISNULL(@SourceURI, [SourceURI]) END,
        [EvidenceLocator] = CASE WHEN @EvidenceLocator_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceLocator, [EvidenceLocator]) END,
        [EvidenceFingerprint] = ISNULL(@EvidenceFingerprint, [EvidenceFingerprint]),
        [ClaimText] = ISNULL(@ClaimText, [ClaimText]),
        [ExcerptText] = ISNULL(@ExcerptText, [ExcerptText]),
        [SourceDate] = CASE WHEN @SourceDate_Clear = 1 THEN NULL ELSE ISNULL(@SourceDate, [SourceDate]) END,
        [ObservedAt] = ISNULL(@ObservedAt, [ObservedAt]),
        [IdentityStatus] = ISNULL(@IdentityStatus, [IdentityStatus]),
        [ConfidenceScore] = ISNULL(@ConfidenceScore, [ConfidenceScore]),
        [TrustTier] = ISNULL(@TrustTier, [TrustTier]),
        [AccessRuleLabel] = CASE WHEN @AccessRuleLabel_Clear = 1 THEN NULL ELSE ISNULL(@AccessRuleLabel, [AccessRuleLabel]) END,
        [ConflictDisposition] = CASE WHEN @ConflictDisposition_Clear = 1 THEN NULL ELSE ISNULL(@ConflictDisposition, [ConflictDisposition]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestCitations] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestCitations]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestCitation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestCitation]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digest Documents */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestDocuments]
AS
SELECT
    r.*,
    MJRecordDigestType_RecordDigestTypeID.[Name] AS [RecordDigestType],
    MJEntity_EntityID.[Name] AS [Entity],
    MJArtifact_ArtifactID.[Name] AS [Artifact],
    MJArtifactVersion_LatestArtifactVersionID.[Name] AS [LatestArtifactVersion]
FROM
    [${flyway:defaultSchema}].[RecordDigestDocument] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordDigestType] AS MJRecordDigestType_RecordDigestTypeID
  ON
    [r].[RecordDigestTypeID] = MJRecordDigestType_RecordDigestTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Artifact] AS MJArtifact_ArtifactID
  ON
    [r].[ArtifactID] = MJArtifact_ArtifactID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_LatestArtifactVersionID
  ON
    [r].[LatestArtifactVersionID] = MJArtifactVersion_LatestArtifactVersionID.[ID]
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestDocument]
    @ID uniqueidentifier = NULL,
    @RecordDigestTypeID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(450),
    @ProfileHash nvarchar(64),
    @AudienceProfileJSON_Clear bit = 0,
    @AudienceProfileJSON nvarchar(MAX) = NULL,
    @ArtifactID_Clear bit = 0,
    @ArtifactID uniqueidentifier = NULL,
    @RecordArtifactID_Clear bit = 0,
    @RecordArtifactID uniqueidentifier = NULL,
    @LatestDigestID_Clear bit = 0,
    @LatestDigestID uniqueidentifier = NULL,
    @LatestArtifactVersionID_Clear bit = 0,
    @LatestArtifactVersionID uniqueidentifier = NULL,
    @CurrentGeneration bigint = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestDocument]
            (
                [ID],
                [RecordDigestTypeID],
                [EntityID],
                [RecordID],
                [ProfileHash],
                [AudienceProfileJSON],
                [ArtifactID],
                [RecordArtifactID],
                [LatestDigestID],
                [LatestArtifactVersionID],
                [CurrentGeneration],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RecordDigestTypeID,
                @EntityID,
                @RecordID,
                @ProfileHash,
                CASE WHEN @AudienceProfileJSON_Clear = 1 THEN NULL ELSE ISNULL(@AudienceProfileJSON, NULL) END,
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END,
                CASE WHEN @RecordArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@RecordArtifactID, NULL) END,
                CASE WHEN @LatestDigestID_Clear = 1 THEN NULL ELSE ISNULL(@LatestDigestID, NULL) END,
                CASE WHEN @LatestArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@LatestArtifactVersionID, NULL) END,
                ISNULL(@CurrentGeneration, 0),
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestDocument]
            (
                [RecordDigestTypeID],
                [EntityID],
                [RecordID],
                [ProfileHash],
                [AudienceProfileJSON],
                [ArtifactID],
                [RecordArtifactID],
                [LatestDigestID],
                [LatestArtifactVersionID],
                [CurrentGeneration],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RecordDigestTypeID,
                @EntityID,
                @RecordID,
                @ProfileHash,
                CASE WHEN @AudienceProfileJSON_Clear = 1 THEN NULL ELSE ISNULL(@AudienceProfileJSON, NULL) END,
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END,
                CASE WHEN @RecordArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@RecordArtifactID, NULL) END,
                CASE WHEN @LatestDigestID_Clear = 1 THEN NULL ELSE ISNULL(@LatestDigestID, NULL) END,
                CASE WHEN @LatestArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@LatestArtifactVersionID, NULL) END,
                ISNULL(@CurrentGeneration, 0),
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestDocuments] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestDocument]
    @ID uniqueidentifier,
    @RecordDigestTypeID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(450) = NULL,
    @ProfileHash nvarchar(64) = NULL,
    @AudienceProfileJSON_Clear bit = 0,
    @AudienceProfileJSON nvarchar(MAX) = NULL,
    @ArtifactID_Clear bit = 0,
    @ArtifactID uniqueidentifier = NULL,
    @RecordArtifactID_Clear bit = 0,
    @RecordArtifactID uniqueidentifier = NULL,
    @LatestDigestID_Clear bit = 0,
    @LatestDigestID uniqueidentifier = NULL,
    @LatestArtifactVersionID_Clear bit = 0,
    @LatestArtifactVersionID uniqueidentifier = NULL,
    @CurrentGeneration bigint = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestDocument]
    SET
        [RecordDigestTypeID] = ISNULL(@RecordDigestTypeID, [RecordDigestTypeID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [ProfileHash] = ISNULL(@ProfileHash, [ProfileHash]),
        [AudienceProfileJSON] = CASE WHEN @AudienceProfileJSON_Clear = 1 THEN NULL ELSE ISNULL(@AudienceProfileJSON, [AudienceProfileJSON]) END,
        [ArtifactID] = CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, [ArtifactID]) END,
        [RecordArtifactID] = CASE WHEN @RecordArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@RecordArtifactID, [RecordArtifactID]) END,
        [LatestDigestID] = CASE WHEN @LatestDigestID_Clear = 1 THEN NULL ELSE ISNULL(@LatestDigestID, [LatestDigestID]) END,
        [LatestArtifactVersionID] = CASE WHEN @LatestArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@LatestArtifactVersionID, [LatestArtifactVersionID]) END,
        [CurrentGeneration] = ISNULL(@CurrentGeneration, [CurrentGeneration]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestDocuments] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestDocuments]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestDocument]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestDocument]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digest Epoches */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestEpoches]
AS
SELECT
    r.*,
    MJUser_AdvancedByUserID.[Name] AS [AdvancedByUser]
FROM
    [${flyway:defaultSchema}].[RecordDigestEpoch] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_AdvancedByUserID
  ON
    [r].[AdvancedByUserID] = MJUser_AdvancedByUserID.[ID]
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestEpoch]
    @ID uniqueidentifier = NULL,
    @ScopeKind nvarchar(40),
    @ScopeKey nvarchar(255),
    @Generation bigint = NULL,
    @LastReason_Clear bit = 0,
    @LastReason nvarchar(500) = NULL,
    @AdvancedByUserID_Clear bit = 0,
    @AdvancedByUserID uniqueidentifier = NULL,
    @AdvancedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestEpoch]
            (
                [ID],
                [ScopeKind],
                [ScopeKey],
                [Generation],
                [LastReason],
                [AdvancedByUserID],
                [AdvancedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ScopeKind,
                @ScopeKey,
                ISNULL(@Generation, 1),
                CASE WHEN @LastReason_Clear = 1 THEN NULL ELSE ISNULL(@LastReason, NULL) END,
                CASE WHEN @AdvancedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdvancedByUserID, NULL) END,
                ISNULL(@AdvancedAt, getutcdate())
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestEpoch]
            (
                [ScopeKind],
                [ScopeKey],
                [Generation],
                [LastReason],
                [AdvancedByUserID],
                [AdvancedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ScopeKind,
                @ScopeKey,
                ISNULL(@Generation, 1),
                CASE WHEN @LastReason_Clear = 1 THEN NULL ELSE ISNULL(@LastReason, NULL) END,
                CASE WHEN @AdvancedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdvancedByUserID, NULL) END,
                ISNULL(@AdvancedAt, getutcdate())
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestEpoches] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestEpoch]
    @ID uniqueidentifier,
    @ScopeKind nvarchar(40) = NULL,
    @ScopeKey nvarchar(255) = NULL,
    @Generation bigint = NULL,
    @LastReason_Clear bit = 0,
    @LastReason nvarchar(500) = NULL,
    @AdvancedByUserID_Clear bit = 0,
    @AdvancedByUserID uniqueidentifier = NULL,
    @AdvancedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestEpoch]
    SET
        [ScopeKind] = ISNULL(@ScopeKind, [ScopeKind]),
        [ScopeKey] = ISNULL(@ScopeKey, [ScopeKey]),
        [Generation] = ISNULL(@Generation, [Generation]),
        [LastReason] = CASE WHEN @LastReason_Clear = 1 THEN NULL ELSE ISNULL(@LastReason, [LastReason]) END,
        [AdvancedByUserID] = CASE WHEN @AdvancedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdvancedByUserID, [AdvancedByUserID]) END,
        [AdvancedAt] = ISNULL(@AdvancedAt, [AdvancedAt]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestEpoches] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestEpoches]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestEpoch]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestEpoch]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digest Requests */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestRequests]
AS
SELECT
    r.*,
    MJUser_RequestedByUserID.[Name] AS [RequestedByUser]
FROM
    [${flyway:defaultSchema}].[RecordDigestRequest] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RequestedByUserID
  ON
    [r].[RequestedByUserID] = MJUser_RequestedByUserID.[ID]
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestRequest]
    @ID uniqueidentifier = NULL,
    @DocumentID uniqueidentifier,
    @RecordDigestID_Clear bit = 0,
    @RecordDigestID uniqueidentifier = NULL,
    @RequestedByUserID uniqueidentifier,
    @IdempotencyKey nvarchar(150),
    @MaxAgeSeconds_Clear bit = 0,
    @MaxAgeSeconds int = NULL,
    @ForceRefresh bit = NULL,
    @Status nvarchar(20) = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestRequest]
            (
                [ID],
                [DocumentID],
                [RecordDigestID],
                [RequestedByUserID],
                [IdempotencyKey],
                [MaxAgeSeconds],
                [ForceRefresh],
                [Status],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @DocumentID,
                CASE WHEN @RecordDigestID_Clear = 1 THEN NULL ELSE ISNULL(@RecordDigestID, NULL) END,
                @RequestedByUserID,
                @IdempotencyKey,
                CASE WHEN @MaxAgeSeconds_Clear = 1 THEN NULL ELSE ISNULL(@MaxAgeSeconds, NULL) END,
                ISNULL(@ForceRefresh, 0),
                ISNULL(@Status, 'Pending'),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestRequest]
            (
                [DocumentID],
                [RecordDigestID],
                [RequestedByUserID],
                [IdempotencyKey],
                [MaxAgeSeconds],
                [ForceRefresh],
                [Status],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @DocumentID,
                CASE WHEN @RecordDigestID_Clear = 1 THEN NULL ELSE ISNULL(@RecordDigestID, NULL) END,
                @RequestedByUserID,
                @IdempotencyKey,
                CASE WHEN @MaxAgeSeconds_Clear = 1 THEN NULL ELSE ISNULL(@MaxAgeSeconds, NULL) END,
                ISNULL(@ForceRefresh, 0),
                ISNULL(@Status, 'Pending'),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestRequests] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestRequest]
    @ID uniqueidentifier,
    @DocumentID uniqueidentifier = NULL,
    @RecordDigestID_Clear bit = 0,
    @RecordDigestID uniqueidentifier = NULL,
    @RequestedByUserID uniqueidentifier = NULL,
    @IdempotencyKey nvarchar(150) = NULL,
    @MaxAgeSeconds_Clear bit = 0,
    @MaxAgeSeconds int = NULL,
    @ForceRefresh bit = NULL,
    @Status nvarchar(20) = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestRequest]
    SET
        [DocumentID] = ISNULL(@DocumentID, [DocumentID]),
        [RecordDigestID] = CASE WHEN @RecordDigestID_Clear = 1 THEN NULL ELSE ISNULL(@RecordDigestID, [RecordDigestID]) END,
        [RequestedByUserID] = ISNULL(@RequestedByUserID, [RequestedByUserID]),
        [IdempotencyKey] = ISNULL(@IdempotencyKey, [IdempotencyKey]),
        [MaxAgeSeconds] = CASE WHEN @MaxAgeSeconds_Clear = 1 THEN NULL ELSE ISNULL(@MaxAgeSeconds, [MaxAgeSeconds]) END,
        [ForceRefresh] = ISNULL(@ForceRefresh, [ForceRefresh]),
        [Status] = ISNULL(@Status, [Status]),
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestRequests] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestRequests]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestRequest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestRequest]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digest Type Sources */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestTypeSources]
AS
SELECT
    r.*,
    MJRecordDigestType_RecordDigestTypeID.[Name] AS [RecordDigestType],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[RecordDigestTypeSource] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordDigestType] AS MJRecordDigestType_RecordDigestTypeID
  ON
    [r].[RecordDigestTypeID] = MJRecordDigestType_RecordDigestTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [r].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordDigestTypeSources] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Record Digest Type Sources */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Type Sources
-- Item: Permissions for vwRecordDigestTypeSources
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordDigestTypeSources] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Record Digest Type Sources */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Type Sources
-- Item: spCreateRecordDigestTypeSource
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RecordDigestTypeSource
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRecordDigestTypeSource]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestTypeSource];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestTypeSource]
    @ID uniqueidentifier = NULL,
    @RecordDigestTypeID uniqueidentifier,
    @SourceKey nvarchar(150),
    @OwnerApp nvarchar(150) = NULL,
    @Kind nvarchar(30),
    @ProviderKey_Clear bit = 0,
    @ProviderKey nvarchar(150) = NULL,
    @ProviderVersion_Clear bit = 0,
    @ProviderVersion nvarchar(50) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @PathExpression_Clear bit = 0,
    @PathExpression nvarchar(500) = NULL,
    @FilterExpression_Clear bit = 0,
    @FilterExpression nvarchar(1000) = NULL,
    @AllowedFieldsJSON_Clear bit = 0,
    @AllowedFieldsJSON nvarchar(MAX) = NULL,
    @Guidance_Clear bit = 0,
    @Guidance nvarchar(MAX) = NULL,
    @Sequence int = NULL,
    @TrustTier nvarchar(20) = NULL,
    @IdentityThreshold_Clear bit = 0,
    @IdentityThreshold decimal(5, 4) = NULL,
    @MaxRecords_Clear bit = 0,
    @MaxRecords int = NULL,
    @MaxDepth_Clear bit = 0,
    @MaxDepth int = NULL,
    @MaxCostUSD_Clear bit = 0,
    @MaxCostUSD decimal(18, 6) = NULL,
    @ConfigurationJSON_Clear bit = 0,
    @ConfigurationJSON nvarchar(MAX) = NULL,
    @Enabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestTypeSource]
            (
                [ID],
                [RecordDigestTypeID],
                [SourceKey],
                [OwnerApp],
                [Kind],
                [ProviderKey],
                [ProviderVersion],
                [SourceEntityID],
                [PathExpression],
                [FilterExpression],
                [AllowedFieldsJSON],
                [Guidance],
                [Sequence],
                [TrustTier],
                [IdentityThreshold],
                [MaxRecords],
                [MaxDepth],
                [MaxCostUSD],
                [ConfigurationJSON],
                [Enabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RecordDigestTypeID,
                @SourceKey,
                ISNULL(@OwnerApp, 'MJ Core'),
                @Kind,
                CASE WHEN @ProviderKey_Clear = 1 THEN NULL ELSE ISNULL(@ProviderKey, NULL) END,
                CASE WHEN @ProviderVersion_Clear = 1 THEN NULL ELSE ISNULL(@ProviderVersion, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @PathExpression_Clear = 1 THEN NULL ELSE ISNULL(@PathExpression, NULL) END,
                CASE WHEN @FilterExpression_Clear = 1 THEN NULL ELSE ISNULL(@FilterExpression, NULL) END,
                CASE WHEN @AllowedFieldsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFieldsJSON, NULL) END,
                CASE WHEN @Guidance_Clear = 1 THEN NULL ELSE ISNULL(@Guidance, NULL) END,
                ISNULL(@Sequence, 100),
                ISNULL(@TrustTier, 'Medium'),
                CASE WHEN @IdentityThreshold_Clear = 1 THEN NULL ELSE ISNULL(@IdentityThreshold, NULL) END,
                CASE WHEN @MaxRecords_Clear = 1 THEN NULL ELSE ISNULL(@MaxRecords, NULL) END,
                CASE WHEN @MaxDepth_Clear = 1 THEN NULL ELSE ISNULL(@MaxDepth, NULL) END,
                CASE WHEN @MaxCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostUSD, NULL) END,
                CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, NULL) END,
                ISNULL(@Enabled, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestTypeSource]
            (
                [RecordDigestTypeID],
                [SourceKey],
                [OwnerApp],
                [Kind],
                [ProviderKey],
                [ProviderVersion],
                [SourceEntityID],
                [PathExpression],
                [FilterExpression],
                [AllowedFieldsJSON],
                [Guidance],
                [Sequence],
                [TrustTier],
                [IdentityThreshold],
                [MaxRecords],
                [MaxDepth],
                [MaxCostUSD],
                [ConfigurationJSON],
                [Enabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RecordDigestTypeID,
                @SourceKey,
                ISNULL(@OwnerApp, 'MJ Core'),
                @Kind,
                CASE WHEN @ProviderKey_Clear = 1 THEN NULL ELSE ISNULL(@ProviderKey, NULL) END,
                CASE WHEN @ProviderVersion_Clear = 1 THEN NULL ELSE ISNULL(@ProviderVersion, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @PathExpression_Clear = 1 THEN NULL ELSE ISNULL(@PathExpression, NULL) END,
                CASE WHEN @FilterExpression_Clear = 1 THEN NULL ELSE ISNULL(@FilterExpression, NULL) END,
                CASE WHEN @AllowedFieldsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFieldsJSON, NULL) END,
                CASE WHEN @Guidance_Clear = 1 THEN NULL ELSE ISNULL(@Guidance, NULL) END,
                ISNULL(@Sequence, 100),
                ISNULL(@TrustTier, 'Medium'),
                CASE WHEN @IdentityThreshold_Clear = 1 THEN NULL ELSE ISNULL(@IdentityThreshold, NULL) END,
                CASE WHEN @MaxRecords_Clear = 1 THEN NULL ELSE ISNULL(@MaxRecords, NULL) END,
                CASE WHEN @MaxDepth_Clear = 1 THEN NULL ELSE ISNULL(@MaxDepth, NULL) END,
                CASE WHEN @MaxCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostUSD, NULL) END,
                CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, NULL) END,
                ISNULL(@Enabled, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestTypeSources] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Record Digest Type Sources */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Record Digest Type Sources */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Type Sources
-- Item: spUpdateRecordDigestTypeSource
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RecordDigestTypeSource
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRecordDigestTypeSource]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestTypeSource];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestTypeSource]
    @ID uniqueidentifier,
    @RecordDigestTypeID uniqueidentifier = NULL,
    @SourceKey nvarchar(150) = NULL,
    @OwnerApp nvarchar(150) = NULL,
    @Kind nvarchar(30) = NULL,
    @ProviderKey_Clear bit = 0,
    @ProviderKey nvarchar(150) = NULL,
    @ProviderVersion_Clear bit = 0,
    @ProviderVersion nvarchar(50) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @PathExpression_Clear bit = 0,
    @PathExpression nvarchar(500) = NULL,
    @FilterExpression_Clear bit = 0,
    @FilterExpression nvarchar(1000) = NULL,
    @AllowedFieldsJSON_Clear bit = 0,
    @AllowedFieldsJSON nvarchar(MAX) = NULL,
    @Guidance_Clear bit = 0,
    @Guidance nvarchar(MAX) = NULL,
    @Sequence int = NULL,
    @TrustTier nvarchar(20) = NULL,
    @IdentityThreshold_Clear bit = 0,
    @IdentityThreshold decimal(5, 4) = NULL,
    @MaxRecords_Clear bit = 0,
    @MaxRecords int = NULL,
    @MaxDepth_Clear bit = 0,
    @MaxDepth int = NULL,
    @MaxCostUSD_Clear bit = 0,
    @MaxCostUSD decimal(18, 6) = NULL,
    @ConfigurationJSON_Clear bit = 0,
    @ConfigurationJSON nvarchar(MAX) = NULL,
    @Enabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestTypeSource]
    SET
        [RecordDigestTypeID] = ISNULL(@RecordDigestTypeID, [RecordDigestTypeID]),
        [SourceKey] = ISNULL(@SourceKey, [SourceKey]),
        [OwnerApp] = ISNULL(@OwnerApp, [OwnerApp]),
        [Kind] = ISNULL(@Kind, [Kind]),
        [ProviderKey] = CASE WHEN @ProviderKey_Clear = 1 THEN NULL ELSE ISNULL(@ProviderKey, [ProviderKey]) END,
        [ProviderVersion] = CASE WHEN @ProviderVersion_Clear = 1 THEN NULL ELSE ISNULL(@ProviderVersion, [ProviderVersion]) END,
        [SourceEntityID] = CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, [SourceEntityID]) END,
        [PathExpression] = CASE WHEN @PathExpression_Clear = 1 THEN NULL ELSE ISNULL(@PathExpression, [PathExpression]) END,
        [FilterExpression] = CASE WHEN @FilterExpression_Clear = 1 THEN NULL ELSE ISNULL(@FilterExpression, [FilterExpression]) END,
        [AllowedFieldsJSON] = CASE WHEN @AllowedFieldsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFieldsJSON, [AllowedFieldsJSON]) END,
        [Guidance] = CASE WHEN @Guidance_Clear = 1 THEN NULL ELSE ISNULL(@Guidance, [Guidance]) END,
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [TrustTier] = ISNULL(@TrustTier, [TrustTier]),
        [IdentityThreshold] = CASE WHEN @IdentityThreshold_Clear = 1 THEN NULL ELSE ISNULL(@IdentityThreshold, [IdentityThreshold]) END,
        [MaxRecords] = CASE WHEN @MaxRecords_Clear = 1 THEN NULL ELSE ISNULL(@MaxRecords, [MaxRecords]) END,
        [MaxDepth] = CASE WHEN @MaxDepth_Clear = 1 THEN NULL ELSE ISNULL(@MaxDepth, [MaxDepth]) END,
        [MaxCostUSD] = CASE WHEN @MaxCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@MaxCostUSD, [MaxCostUSD]) END,
        [ConfigurationJSON] = CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, [ConfigurationJSON]) END,
        [Enabled] = ISNULL(@Enabled, [Enabled]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestTypeSources] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestTypeSources]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Record Digest Type Sources */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Record Digest Type Sources */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Type Sources
-- Item: spDeleteRecordDigestTypeSource
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RecordDigestTypeSource
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRecordDigestTypeSource]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestTypeSource];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestTypeSource]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestTypeSource]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Record Digest Type Sources */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordDigestTypeSource] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for RecordDigestType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_EntityID ON [${flyway:defaultSchema}].[RecordDigestType] ([EntityID]);

-- Index for foreign key AgentID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_AgentID ON [${flyway:defaultSchema}].[RecordDigestType] ([AgentID]);

-- Index for foreign key PromptID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_PromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_PromptID ON [${flyway:defaultSchema}].[RecordDigestType] ([PromptID]);

-- Index for foreign key RunAsUserID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_RunAsUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RunAsUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_RunAsUserID ON [${flyway:defaultSchema}].[RecordDigestType] ([RunAsUserID]);

-- Index for foreign key ReaderRoleID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_ReaderRoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ReaderRoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_ReaderRoleID ON [${flyway:defaultSchema}].[RecordDigestType] ([ReaderRoleID]);

-- Index for foreign key BuilderRoleID in table RecordDigestType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestType_BuilderRoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'BuilderRoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestType_BuilderRoleID ON [${flyway:defaultSchema}].[RecordDigestType] ([BuilderRoleID]);

/* Base View SQL for MJ: Record Digest Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: vwRecordDigestTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Digest Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RecordDigestType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRecordDigestTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRecordDigestTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigestTypes]
AS
SELECT
    r.*,
    MJEntity_EntityID.[Name] AS [Entity],
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJAIPrompt_PromptID.[Name] AS [Prompt],
    MJUser_RunAsUserID.[Name] AS [RunAsUser],
    MJRole_ReaderRoleID.[Name] AS [ReaderRole],
    MJRole_BuilderRoleID.[Name] AS [BuilderRole]
FROM
    [${flyway:defaultSchema}].[RecordDigestType] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [r].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_PromptID
  ON
    [r].[PromptID] = MJAIPrompt_PromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RunAsUserID
  ON
    [r].[RunAsUserID] = MJUser_RunAsUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_ReaderRoleID
  ON
    [r].[ReaderRoleID] = MJRole_ReaderRoleID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_BuilderRoleID
  ON
    [r].[BuilderRoleID] = MJRole_BuilderRoleID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordDigestTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Record Digest Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: Permissions for vwRecordDigestTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordDigestTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Record Digest Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: spCreateRecordDigestType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RecordDigestType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRecordDigestType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigestType]
    @ID uniqueidentifier = NULL,
    @EntityID uniqueidentifier,
    @TypeKey nvarchar(150),
    @Name nvarchar(255),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Purpose nvarchar(1000),
    @Instructions_Clear bit = 0,
    @Instructions nvarchar(MAX) = NULL,
    @TargetWords int = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @PromptID_Clear bit = 0,
    @PromptID uniqueidentifier = NULL,
    @RunAsUserID uniqueidentifier,
    @ReaderRoleID uniqueidentifier,
    @BuilderRoleID_Clear bit = 0,
    @BuilderRoleID uniqueidentifier = NULL,
    @OwnerApp nvarchar(150) = NULL,
    @MaxCostUSD decimal(18, 6) = NULL,
    @MaxDurationSeconds int = NULL,
    @MaxDepth int = NULL,
    @MaxRecords int = NULL,
    @IdentityMatchThreshold decimal(5, 4) = NULL,
    @AllowPartialResults bit = NULL,
    @PolicyJSON_Clear bit = 0,
    @PolicyJSON nvarchar(MAX) = NULL,
    @Revision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestType]
            (
                [ID],
                [EntityID],
                [TypeKey],
                [Name],
                [Description],
                [Purpose],
                [Instructions],
                [TargetWords],
                [AgentID],
                [PromptID],
                [RunAsUserID],
                [ReaderRoleID],
                [BuilderRoleID],
                [OwnerApp],
                [MaxCostUSD],
                [MaxDurationSeconds],
                [MaxDepth],
                [MaxRecords],
                [IdentityMatchThreshold],
                [AllowPartialResults],
                [PolicyJSON],
                [Revision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityID,
                @TypeKey,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @Purpose,
                CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, NULL) END,
                ISNULL(@TargetWords, 500),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, NULL) END,
                @RunAsUserID,
                @ReaderRoleID,
                CASE WHEN @BuilderRoleID_Clear = 1 THEN NULL ELSE ISNULL(@BuilderRoleID, NULL) END,
                ISNULL(@OwnerApp, 'MJ Core'),
                ISNULL(@MaxCostUSD, 0.350000),
                ISNULL(@MaxDurationSeconds, 60),
                ISNULL(@MaxDepth, 2),
                ISNULL(@MaxRecords, 50),
                ISNULL(@IdentityMatchThreshold, 0.8500),
                ISNULL(@AllowPartialResults, 0),
                CASE WHEN @PolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@PolicyJSON, NULL) END,
                ISNULL(@Revision, 1),
                ISNULL(@Status, 'Draft')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigestType]
            (
                [EntityID],
                [TypeKey],
                [Name],
                [Description],
                [Purpose],
                [Instructions],
                [TargetWords],
                [AgentID],
                [PromptID],
                [RunAsUserID],
                [ReaderRoleID],
                [BuilderRoleID],
                [OwnerApp],
                [MaxCostUSD],
                [MaxDurationSeconds],
                [MaxDepth],
                [MaxRecords],
                [IdentityMatchThreshold],
                [AllowPartialResults],
                [PolicyJSON],
                [Revision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityID,
                @TypeKey,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @Purpose,
                CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, NULL) END,
                ISNULL(@TargetWords, 500),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, NULL) END,
                @RunAsUserID,
                @ReaderRoleID,
                CASE WHEN @BuilderRoleID_Clear = 1 THEN NULL ELSE ISNULL(@BuilderRoleID, NULL) END,
                ISNULL(@OwnerApp, 'MJ Core'),
                ISNULL(@MaxCostUSD, 0.350000),
                ISNULL(@MaxDurationSeconds, 60),
                ISNULL(@MaxDepth, 2),
                ISNULL(@MaxRecords, 50),
                ISNULL(@IdentityMatchThreshold, 0.8500),
                ISNULL(@AllowPartialResults, 0),
                CASE WHEN @PolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@PolicyJSON, NULL) END,
                ISNULL(@Revision, 1),
                ISNULL(@Status, 'Draft')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigestTypes] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordDigestType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Record Digest Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordDigestType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Record Digest Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: spUpdateRecordDigestType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RecordDigestType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRecordDigestType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigestType]
    @ID uniqueidentifier,
    @EntityID uniqueidentifier = NULL,
    @TypeKey nvarchar(150) = NULL,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Purpose nvarchar(1000) = NULL,
    @Instructions_Clear bit = 0,
    @Instructions nvarchar(MAX) = NULL,
    @TargetWords int = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @PromptID_Clear bit = 0,
    @PromptID uniqueidentifier = NULL,
    @RunAsUserID uniqueidentifier = NULL,
    @ReaderRoleID uniqueidentifier = NULL,
    @BuilderRoleID_Clear bit = 0,
    @BuilderRoleID uniqueidentifier = NULL,
    @OwnerApp nvarchar(150) = NULL,
    @MaxCostUSD decimal(18, 6) = NULL,
    @MaxDurationSeconds int = NULL,
    @MaxDepth int = NULL,
    @MaxRecords int = NULL,
    @IdentityMatchThreshold decimal(5, 4) = NULL,
    @AllowPartialResults bit = NULL,
    @PolicyJSON_Clear bit = 0,
    @PolicyJSON nvarchar(MAX) = NULL,
    @Revision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigestType]
    SET
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [TypeKey] = ISNULL(@TypeKey, [TypeKey]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Purpose] = ISNULL(@Purpose, [Purpose]),
        [Instructions] = CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, [Instructions]) END,
        [TargetWords] = ISNULL(@TargetWords, [TargetWords]),
        [AgentID] = CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, [AgentID]) END,
        [PromptID] = CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, [PromptID]) END,
        [RunAsUserID] = ISNULL(@RunAsUserID, [RunAsUserID]),
        [ReaderRoleID] = ISNULL(@ReaderRoleID, [ReaderRoleID]),
        [BuilderRoleID] = CASE WHEN @BuilderRoleID_Clear = 1 THEN NULL ELSE ISNULL(@BuilderRoleID, [BuilderRoleID]) END,
        [OwnerApp] = ISNULL(@OwnerApp, [OwnerApp]),
        [MaxCostUSD] = ISNULL(@MaxCostUSD, [MaxCostUSD]),
        [MaxDurationSeconds] = ISNULL(@MaxDurationSeconds, [MaxDurationSeconds]),
        [MaxDepth] = ISNULL(@MaxDepth, [MaxDepth]),
        [MaxRecords] = ISNULL(@MaxRecords, [MaxRecords]),
        [IdentityMatchThreshold] = ISNULL(@IdentityMatchThreshold, [IdentityMatchThreshold]),
        [AllowPartialResults] = ISNULL(@AllowPartialResults, [AllowPartialResults]),
        [PolicyJSON] = CASE WHEN @PolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@PolicyJSON, [PolicyJSON]) END,
        [Revision] = ISNULL(@Revision, [Revision]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigestTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigestTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordDigestType] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Record Digest Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordDigestType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Record Digest Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Digest Types
-- Item: spDeleteRecordDigestType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RecordDigestType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRecordDigestType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigestType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigestType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* Base View SQL for MJ: Record Digests */
CREATE VIEW [${flyway:defaultSchema}].[vwRecordDigests]
AS
SELECT
    r.*,
    MJRecordDigestType_RecordDigestTypeID.[Name] AS [RecordDigestType],
    MJEntity_EntityID.[Name] AS [Entity],
    MJUser_RequestedByUserID.[Name] AS [RequestedByUser],
    MJUser_BuiltAsUserID.[Name] AS [BuiltAsUser],
    MJAIAgentRun_AgentRunID.[RunName] AS [AgentRun],
    MJArtifactVersion_ArtifactVersionID.[Name] AS [ArtifactVersion]
FROM
    [${flyway:defaultSchema}].[RecordDigest] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordDigestType] AS MJRecordDigestType_RecordDigestTypeID
  ON
    [r].[RecordDigestTypeID] = MJRecordDigestType_RecordDigestTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RequestedByUserID
  ON
    [r].[RequestedByUserID] = MJUser_RequestedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_BuiltAsUserID
  ON
    [r].[BuiltAsUserID] = MJUser_BuiltAsUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_AgentRunID
  ON
    [r].[AgentRunID] = MJAIAgentRun_AgentRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_ArtifactVersionID
  ON
    [r].[ArtifactVersionID] = MJArtifactVersion_ArtifactVersionID.[ID]
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordDigest]
    @ID uniqueidentifier = NULL,
    @DocumentID uniqueidentifier,
    @RecordDigestTypeID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(450),
    @Generation bigint = NULL,
    @VersionNumber int = NULL,
    @RequestedByUserID uniqueidentifier,
    @BuiltAsUserID uniqueidentifier,
    @ProcessRunID_Clear bit = 0,
    @ProcessRunID uniqueidentifier = NULL,
    @AgentRunID_Clear bit = 0,
    @AgentRunID uniqueidentifier = NULL,
    @ArtifactVersionID_Clear bit = 0,
    @ArtifactVersionID uniqueidentifier = NULL,
    @SourceHash_Clear bit = 0,
    @SourceHash nvarchar(64) = NULL,
    @RecipeHash_Clear bit = 0,
    @RecipeHash nvarchar(64) = NULL,
    @PolicyHash_Clear bit = 0,
    @PolicyHash nvarchar(64) = NULL,
    @EpochVectorJSON_Clear bit = 0,
    @EpochVectorJSON nvarchar(MAX) = NULL,
    @InputManifestJSON_Clear bit = 0,
    @InputManifestJSON nvarchar(MAX) = NULL,
    @PendingDisambiguationsJSON_Clear bit = 0,
    @PendingDisambiguationsJSON nvarchar(MAX) = NULL,
    @CheckpointJSON_Clear bit = 0,
    @CheckpointJSON nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @LimitReason_Clear bit = 0,
    @LimitReason nvarchar(30) = NULL,
    @EstimatedCostUSD decimal(18, 6) = NULL,
    @ActualCostUSD decimal(18, 6) = NULL,
    @RecordsExamined int = NULL,
    @SourceCount int = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @AsOfAt_Clear bit = 0,
    @AsOfAt datetimeoffset = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordDigest]
            (
                [ID],
                [DocumentID],
                [RecordDigestTypeID],
                [EntityID],
                [RecordID],
                [Generation],
                [VersionNumber],
                [RequestedByUserID],
                [BuiltAsUserID],
                [ProcessRunID],
                [AgentRunID],
                [ArtifactVersionID],
                [SourceHash],
                [RecipeHash],
                [PolicyHash],
                [EpochVectorJSON],
                [InputManifestJSON],
                [PendingDisambiguationsJSON],
                [CheckpointJSON],
                [Status],
                [LimitReason],
                [EstimatedCostUSD],
                [ActualCostUSD],
                [RecordsExamined],
                [SourceCount],
                [StartedAt],
                [CompletedAt],
                [AsOfAt],
                [ErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @DocumentID,
                @RecordDigestTypeID,
                @EntityID,
                @RecordID,
                ISNULL(@Generation, 1),
                ISNULL(@VersionNumber, 1),
                @RequestedByUserID,
                @BuiltAsUserID,
                CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, NULL) END,
                CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, NULL) END,
                CASE WHEN @ArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactVersionID, NULL) END,
                CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, NULL) END,
                CASE WHEN @RecipeHash_Clear = 1 THEN NULL ELSE ISNULL(@RecipeHash, NULL) END,
                CASE WHEN @PolicyHash_Clear = 1 THEN NULL ELSE ISNULL(@PolicyHash, NULL) END,
                CASE WHEN @EpochVectorJSON_Clear = 1 THEN NULL ELSE ISNULL(@EpochVectorJSON, NULL) END,
                CASE WHEN @InputManifestJSON_Clear = 1 THEN NULL ELSE ISNULL(@InputManifestJSON, NULL) END,
                CASE WHEN @PendingDisambiguationsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PendingDisambiguationsJSON, NULL) END,
                CASE WHEN @CheckpointJSON_Clear = 1 THEN NULL ELSE ISNULL(@CheckpointJSON, NULL) END,
                ISNULL(@Status, 'Queued'),
                CASE WHEN @LimitReason_Clear = 1 THEN NULL ELSE ISNULL(@LimitReason, NULL) END,
                ISNULL(@EstimatedCostUSD, 0),
                ISNULL(@ActualCostUSD, 0),
                ISNULL(@RecordsExamined, 0),
                ISNULL(@SourceCount, 0),
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @AsOfAt_Clear = 1 THEN NULL ELSE ISNULL(@AsOfAt, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordDigest]
            (
                [DocumentID],
                [RecordDigestTypeID],
                [EntityID],
                [RecordID],
                [Generation],
                [VersionNumber],
                [RequestedByUserID],
                [BuiltAsUserID],
                [ProcessRunID],
                [AgentRunID],
                [ArtifactVersionID],
                [SourceHash],
                [RecipeHash],
                [PolicyHash],
                [EpochVectorJSON],
                [InputManifestJSON],
                [PendingDisambiguationsJSON],
                [CheckpointJSON],
                [Status],
                [LimitReason],
                [EstimatedCostUSD],
                [ActualCostUSD],
                [RecordsExamined],
                [SourceCount],
                [StartedAt],
                [CompletedAt],
                [AsOfAt],
                [ErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @DocumentID,
                @RecordDigestTypeID,
                @EntityID,
                @RecordID,
                ISNULL(@Generation, 1),
                ISNULL(@VersionNumber, 1),
                @RequestedByUserID,
                @BuiltAsUserID,
                CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, NULL) END,
                CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, NULL) END,
                CASE WHEN @ArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactVersionID, NULL) END,
                CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, NULL) END,
                CASE WHEN @RecipeHash_Clear = 1 THEN NULL ELSE ISNULL(@RecipeHash, NULL) END,
                CASE WHEN @PolicyHash_Clear = 1 THEN NULL ELSE ISNULL(@PolicyHash, NULL) END,
                CASE WHEN @EpochVectorJSON_Clear = 1 THEN NULL ELSE ISNULL(@EpochVectorJSON, NULL) END,
                CASE WHEN @InputManifestJSON_Clear = 1 THEN NULL ELSE ISNULL(@InputManifestJSON, NULL) END,
                CASE WHEN @PendingDisambiguationsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PendingDisambiguationsJSON, NULL) END,
                CASE WHEN @CheckpointJSON_Clear = 1 THEN NULL ELSE ISNULL(@CheckpointJSON, NULL) END,
                ISNULL(@Status, 'Queued'),
                CASE WHEN @LimitReason_Clear = 1 THEN NULL ELSE ISNULL(@LimitReason, NULL) END,
                ISNULL(@EstimatedCostUSD, 0),
                ISNULL(@ActualCostUSD, 0),
                ISNULL(@RecordsExamined, 0),
                ISNULL(@SourceCount, 0),
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @AsOfAt_Clear = 1 THEN NULL ELSE ISNULL(@AsOfAt, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordDigests] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordDigest]
    @ID uniqueidentifier,
    @DocumentID uniqueidentifier = NULL,
    @RecordDigestTypeID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(450) = NULL,
    @Generation bigint = NULL,
    @VersionNumber int = NULL,
    @RequestedByUserID uniqueidentifier = NULL,
    @BuiltAsUserID uniqueidentifier = NULL,
    @ProcessRunID_Clear bit = 0,
    @ProcessRunID uniqueidentifier = NULL,
    @AgentRunID_Clear bit = 0,
    @AgentRunID uniqueidentifier = NULL,
    @ArtifactVersionID_Clear bit = 0,
    @ArtifactVersionID uniqueidentifier = NULL,
    @SourceHash_Clear bit = 0,
    @SourceHash nvarchar(64) = NULL,
    @RecipeHash_Clear bit = 0,
    @RecipeHash nvarchar(64) = NULL,
    @PolicyHash_Clear bit = 0,
    @PolicyHash nvarchar(64) = NULL,
    @EpochVectorJSON_Clear bit = 0,
    @EpochVectorJSON nvarchar(MAX) = NULL,
    @InputManifestJSON_Clear bit = 0,
    @InputManifestJSON nvarchar(MAX) = NULL,
    @PendingDisambiguationsJSON_Clear bit = 0,
    @PendingDisambiguationsJSON nvarchar(MAX) = NULL,
    @CheckpointJSON_Clear bit = 0,
    @CheckpointJSON nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @LimitReason_Clear bit = 0,
    @LimitReason nvarchar(30) = NULL,
    @EstimatedCostUSD decimal(18, 6) = NULL,
    @ActualCostUSD decimal(18, 6) = NULL,
    @RecordsExamined int = NULL,
    @SourceCount int = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @AsOfAt_Clear bit = 0,
    @AsOfAt datetimeoffset = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordDigest]
    SET
        [DocumentID] = ISNULL(@DocumentID, [DocumentID]),
        [RecordDigestTypeID] = ISNULL(@RecordDigestTypeID, [RecordDigestTypeID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [Generation] = ISNULL(@Generation, [Generation]),
        [VersionNumber] = ISNULL(@VersionNumber, [VersionNumber]),
        [RequestedByUserID] = ISNULL(@RequestedByUserID, [RequestedByUserID]),
        [BuiltAsUserID] = ISNULL(@BuiltAsUserID, [BuiltAsUserID]),
        [ProcessRunID] = CASE WHEN @ProcessRunID_Clear = 1 THEN NULL ELSE ISNULL(@ProcessRunID, [ProcessRunID]) END,
        [AgentRunID] = CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, [AgentRunID]) END,
        [ArtifactVersionID] = CASE WHEN @ArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactVersionID, [ArtifactVersionID]) END,
        [SourceHash] = CASE WHEN @SourceHash_Clear = 1 THEN NULL ELSE ISNULL(@SourceHash, [SourceHash]) END,
        [RecipeHash] = CASE WHEN @RecipeHash_Clear = 1 THEN NULL ELSE ISNULL(@RecipeHash, [RecipeHash]) END,
        [PolicyHash] = CASE WHEN @PolicyHash_Clear = 1 THEN NULL ELSE ISNULL(@PolicyHash, [PolicyHash]) END,
        [EpochVectorJSON] = CASE WHEN @EpochVectorJSON_Clear = 1 THEN NULL ELSE ISNULL(@EpochVectorJSON, [EpochVectorJSON]) END,
        [InputManifestJSON] = CASE WHEN @InputManifestJSON_Clear = 1 THEN NULL ELSE ISNULL(@InputManifestJSON, [InputManifestJSON]) END,
        [PendingDisambiguationsJSON] = CASE WHEN @PendingDisambiguationsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PendingDisambiguationsJSON, [PendingDisambiguationsJSON]) END,
        [CheckpointJSON] = CASE WHEN @CheckpointJSON_Clear = 1 THEN NULL ELSE ISNULL(@CheckpointJSON, [CheckpointJSON]) END,
        [Status] = ISNULL(@Status, [Status]),
        [LimitReason] = CASE WHEN @LimitReason_Clear = 1 THEN NULL ELSE ISNULL(@LimitReason, [LimitReason]) END,
        [EstimatedCostUSD] = ISNULL(@EstimatedCostUSD, [EstimatedCostUSD]),
        [ActualCostUSD] = ISNULL(@ActualCostUSD, [ActualCostUSD]),
        [RecordsExamined] = ISNULL(@RecordsExamined, [RecordsExamined]),
        [SourceCount] = ISNULL(@SourceCount, [SourceCount]),
        [StartedAt] = CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, [StartedAt]) END,
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [AsOfAt] = CASE WHEN @AsOfAt_Clear = 1 THEN NULL ELSE ISNULL(@AsOfAt, [AsOfAt]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordDigests] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordDigests]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordDigest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordDigest]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Record Process Watermarks */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcessWatermark] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID B4C08371-F9E7-41E1-BE9A-B741AE28A8D6 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B4C08371-F9E7-41E1-BE9A-B741AE28A8D6', @RelatedEntityNameFieldMap='WorkQueueTopic';

/* SQL text to update entity field related entity name field map for entity field ID BDB99D2B-8361-4094-B6F0-9FEE81043A60 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='BDB99D2B-8361-4094-B6F0-9FEE81043A60', @RelatedEntityNameFieldMap='WorkQueueSubscription';

/* SQL text to update entity field related entity name field map for entity field ID 62D6F434-7984-47E3-9B00-913A32749E31 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='62D6F434-7984-47E3-9B00-913A32749E31', @RelatedEntityNameFieldMap='RunAsUser';

/* Index for Foreign Keys for RecordProcess */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key CategoryID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_CategoryID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_CategoryID ON [${flyway:defaultSchema}].[RecordProcess] ([CategoryID]);

-- Index for foreign key EntityID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_EntityID ON [${flyway:defaultSchema}].[RecordProcess] ([EntityID]);

-- Index for foreign key ActionID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_ActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_ActionID ON [${flyway:defaultSchema}].[RecordProcess] ([ActionID]);

-- Index for foreign key AgentID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_AgentID ON [${flyway:defaultSchema}].[RecordProcess] ([AgentID]);

-- Index for foreign key PromptID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_PromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_PromptID ON [${flyway:defaultSchema}].[RecordProcess] ([PromptID]);

-- Index for foreign key ScopeViewID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_ScopeViewID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScopeViewID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_ScopeViewID ON [${flyway:defaultSchema}].[RecordProcess] ([ScopeViewID]);

-- Index for foreign key ScopeListID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_ScopeListID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScopeListID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_ScopeListID ON [${flyway:defaultSchema}].[RecordProcess] ([ScopeListID]);

-- Index for foreign key RedactionModeID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_RedactionModeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_RedactionModeID ON [${flyway:defaultSchema}].[RecordProcess] ([RedactionModeID]);

-- Index for foreign key WorkQueueTopicID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_WorkQueueTopicID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WorkQueueTopicID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_WorkQueueTopicID ON [${flyway:defaultSchema}].[RecordProcess] ([WorkQueueTopicID]);

-- Index for foreign key WorkQueueSubscriptionID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_WorkQueueSubscriptionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WorkQueueSubscriptionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_WorkQueueSubscriptionID ON [${flyway:defaultSchema}].[RecordProcess] ([WorkQueueSubscriptionID]);

-- Index for foreign key RunAsUserID in table RecordProcess
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordProcess_RunAsUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordProcess]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RunAsUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordProcess_RunAsUserID ON [${flyway:defaultSchema}].[RecordProcess] ([RunAsUserID]);

/* Base View SQL for MJ: Record Processes */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: vwRecordProcesses
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Processes
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RecordProcess
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRecordProcesses]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRecordProcesses];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRecordProcesses]
AS
SELECT
    r.*,
    MJRecordProcessCategory_CategoryID.[Name] AS [Category],
    MJEntity_EntityID.[Name] AS [Entity],
    MJAction_ActionID.[Name] AS [Action],
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJAIPrompt_PromptID.[Name] AS [Prompt],
    MJUserView_ScopeViewID.[Name] AS [ScopeView],
    MJList_ScopeListID.[Name] AS [ScopeList],
    MJRedactionMode_RedactionModeID.[Name] AS [RedactionMode],
    MJWorkQueueTopic_WorkQueueTopicID.[Name] AS [WorkQueueTopic],
    MJWorkQueueSubscription_WorkQueueSubscriptionID.[Name] AS [WorkQueueSubscription],
    MJUser_RunAsUserID.[Name] AS [RunAsUser]
FROM
    [${flyway:defaultSchema}].[RecordProcess] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RecordProcessCategory] AS MJRecordProcessCategory_CategoryID
  ON
    [r].[CategoryID] = MJRecordProcessCategory_CategoryID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Action] AS MJAction_ActionID
  ON
    [r].[ActionID] = MJAction_ActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [r].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_PromptID
  ON
    [r].[PromptID] = MJAIPrompt_PromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserView] AS MJUserView_ScopeViewID
  ON
    [r].[ScopeViewID] = MJUserView_ScopeViewID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[List] AS MJList_ScopeListID
  ON
    [r].[ScopeListID] = MJList_ScopeListID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RedactionMode] AS MJRedactionMode_RedactionModeID
  ON
    [r].[RedactionModeID] = MJRedactionMode_RedactionModeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[WorkQueueTopic] AS MJWorkQueueTopic_WorkQueueTopicID
  ON
    [r].[WorkQueueTopicID] = MJWorkQueueTopic_WorkQueueTopicID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[WorkQueueSubscription] AS MJWorkQueueSubscription_WorkQueueSubscriptionID
  ON
    [r].[WorkQueueSubscriptionID] = MJWorkQueueSubscription_WorkQueueSubscriptionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RunAsUserID
  ON
    [r].[RunAsUserID] = MJUser_RunAsUserID.[ID]
GO

REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Record Processes */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: Permissions for vwRecordProcesses
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordProcesses] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Record Processes */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: spCreateRecordProcess
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RecordProcess
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRecordProcess]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRecordProcess];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordProcess]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @EntityID uniqueidentifier,
    @Status nvarchar(20) = NULL,
    @WorkType nvarchar(20),
    @ActionID_Clear bit = 0,
    @ActionID uniqueidentifier = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @PromptID_Clear bit = 0,
    @PromptID uniqueidentifier = NULL,
    @ScopeType nvarchar(20),
    @ScopeViewID_Clear bit = 0,
    @ScopeViewID uniqueidentifier = NULL,
    @ScopeListID_Clear bit = 0,
    @ScopeListID uniqueidentifier = NULL,
    @ScopeFilter_Clear bit = 0,
    @ScopeFilter nvarchar(MAX) = NULL,
    @OnChangeEnabled bit = NULL,
    @OnChangeInvocationType_Clear bit = 0,
    @OnChangeInvocationType nvarchar(30) = NULL,
    @OnChangeFilter_Clear bit = 0,
    @OnChangeFilter nvarchar(MAX) = NULL,
    @ScheduleEnabled bit = NULL,
    @CronExpression_Clear bit = 0,
    @CronExpression nvarchar(120) = NULL,
    @Timezone_Clear bit = 0,
    @Timezone nvarchar(100) = NULL,
    @OnDemandEnabled bit = NULL,
    @InputMapping_Clear bit = 0,
    @InputMapping nvarchar(MAX) = NULL,
    @OutputMapping_Clear bit = 0,
    @OutputMapping nvarchar(MAX) = NULL,
    @SkipUnchanged bit = NULL,
    @WatermarkStrategy_Clear bit = 0,
    @WatermarkStrategy nvarchar(20) = NULL,
    @BatchSize_Clear bit = 0,
    @BatchSize int = NULL,
    @MaxConcurrency_Clear bit = 0,
    @MaxConcurrency int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ChallengerConfiguration_Clear bit = 0,
    @ChallengerConfiguration nvarchar(MAX) = NULL,
    @RedactionModeID_Clear bit = 0,
    @RedactionModeID uniqueidentifier = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @WorkQueueTopicID_Clear bit = 0,
    @WorkQueueTopicID uniqueidentifier = NULL,
    @WorkQueueSubscriptionID_Clear bit = 0,
    @WorkQueueSubscriptionID uniqueidentifier = NULL,
    @RunAsUserID_Clear bit = 0,
    @RunAsUserID uniqueidentifier = NULL,
    @RunCostCapUSD_Clear bit = 0,
    @RunCostCapUSD decimal(18, 6) = NULL,
    @CostCurrency nvarchar(10) = NULL,
    @ScheduleMode nvarchar(30) = NULL,
    @SpreadSlotSeed_Clear bit = 0,
    @SpreadSlotSeed nvarchar(128) = NULL,
    @MissedRunPolicy nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordProcess]
            (
                [ID],
                [Name],
                [Description],
                [CategoryID],
                [EntityID],
                [Status],
                [WorkType],
                [ActionID],
                [AgentID],
                [PromptID],
                [ScopeType],
                [ScopeViewID],
                [ScopeListID],
                [ScopeFilter],
                [OnChangeEnabled],
                [OnChangeInvocationType],
                [OnChangeFilter],
                [ScheduleEnabled],
                [CronExpression],
                [Timezone],
                [OnDemandEnabled],
                [InputMapping],
                [OutputMapping],
                [SkipUnchanged],
                [WatermarkStrategy],
                [BatchSize],
                [MaxConcurrency],
                [Configuration],
                [ChallengerConfiguration],
                [RedactionModeID],
                [ExecutionMode],
                [WorkQueueTopicID],
                [WorkQueueSubscriptionID],
                [RunAsUserID],
                [RunCostCapUSD],
                [CostCurrency],
                [ScheduleMode],
                [SpreadSlotSeed],
                [MissedRunPolicy]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                @EntityID,
                ISNULL(@Status, 'Draft'),
                @WorkType,
                CASE WHEN @ActionID_Clear = 1 THEN NULL ELSE ISNULL(@ActionID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, NULL) END,
                @ScopeType,
                CASE WHEN @ScopeViewID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeViewID, NULL) END,
                CASE WHEN @ScopeListID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeListID, NULL) END,
                CASE WHEN @ScopeFilter_Clear = 1 THEN NULL ELSE ISNULL(@ScopeFilter, NULL) END,
                ISNULL(@OnChangeEnabled, 0),
                CASE WHEN @OnChangeInvocationType_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeInvocationType, NULL) END,
                CASE WHEN @OnChangeFilter_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeFilter, NULL) END,
                ISNULL(@ScheduleEnabled, 0),
                CASE WHEN @CronExpression_Clear = 1 THEN NULL ELSE ISNULL(@CronExpression, NULL) END,
                CASE WHEN @Timezone_Clear = 1 THEN NULL ELSE ISNULL(@Timezone, 'UTC') END,
                ISNULL(@OnDemandEnabled, 1),
                CASE WHEN @InputMapping_Clear = 1 THEN NULL ELSE ISNULL(@InputMapping, NULL) END,
                CASE WHEN @OutputMapping_Clear = 1 THEN NULL ELSE ISNULL(@OutputMapping, NULL) END,
                ISNULL(@SkipUnchanged, 1),
                CASE WHEN @WatermarkStrategy_Clear = 1 THEN NULL ELSE ISNULL(@WatermarkStrategy, NULL) END,
                CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, 100) END,
                CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, 1) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ChallengerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ChallengerConfiguration, NULL) END,
                CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, NULL) END,
                ISNULL(@ExecutionMode, 'InMemory'),
                CASE WHEN @WorkQueueTopicID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueTopicID, NULL) END,
                CASE WHEN @WorkQueueSubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueSubscriptionID, NULL) END,
                CASE WHEN @RunAsUserID_Clear = 1 THEN NULL ELSE ISNULL(@RunAsUserID, NULL) END,
                CASE WHEN @RunCostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@RunCostCapUSD, NULL) END,
                ISNULL(@CostCurrency, 'USD'),
                ISNULL(@ScheduleMode, 'Cron'),
                CASE WHEN @SpreadSlotSeed_Clear = 1 THEN NULL ELSE ISNULL(@SpreadSlotSeed, NULL) END,
                ISNULL(@MissedRunPolicy, 'RunOnce')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordProcess]
            (
                [Name],
                [Description],
                [CategoryID],
                [EntityID],
                [Status],
                [WorkType],
                [ActionID],
                [AgentID],
                [PromptID],
                [ScopeType],
                [ScopeViewID],
                [ScopeListID],
                [ScopeFilter],
                [OnChangeEnabled],
                [OnChangeInvocationType],
                [OnChangeFilter],
                [ScheduleEnabled],
                [CronExpression],
                [Timezone],
                [OnDemandEnabled],
                [InputMapping],
                [OutputMapping],
                [SkipUnchanged],
                [WatermarkStrategy],
                [BatchSize],
                [MaxConcurrency],
                [Configuration],
                [ChallengerConfiguration],
                [RedactionModeID],
                [ExecutionMode],
                [WorkQueueTopicID],
                [WorkQueueSubscriptionID],
                [RunAsUserID],
                [RunCostCapUSD],
                [CostCurrency],
                [ScheduleMode],
                [SpreadSlotSeed],
                [MissedRunPolicy]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                @EntityID,
                ISNULL(@Status, 'Draft'),
                @WorkType,
                CASE WHEN @ActionID_Clear = 1 THEN NULL ELSE ISNULL(@ActionID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, NULL) END,
                @ScopeType,
                CASE WHEN @ScopeViewID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeViewID, NULL) END,
                CASE WHEN @ScopeListID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeListID, NULL) END,
                CASE WHEN @ScopeFilter_Clear = 1 THEN NULL ELSE ISNULL(@ScopeFilter, NULL) END,
                ISNULL(@OnChangeEnabled, 0),
                CASE WHEN @OnChangeInvocationType_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeInvocationType, NULL) END,
                CASE WHEN @OnChangeFilter_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeFilter, NULL) END,
                ISNULL(@ScheduleEnabled, 0),
                CASE WHEN @CronExpression_Clear = 1 THEN NULL ELSE ISNULL(@CronExpression, NULL) END,
                CASE WHEN @Timezone_Clear = 1 THEN NULL ELSE ISNULL(@Timezone, 'UTC') END,
                ISNULL(@OnDemandEnabled, 1),
                CASE WHEN @InputMapping_Clear = 1 THEN NULL ELSE ISNULL(@InputMapping, NULL) END,
                CASE WHEN @OutputMapping_Clear = 1 THEN NULL ELSE ISNULL(@OutputMapping, NULL) END,
                ISNULL(@SkipUnchanged, 1),
                CASE WHEN @WatermarkStrategy_Clear = 1 THEN NULL ELSE ISNULL(@WatermarkStrategy, NULL) END,
                CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, 100) END,
                CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, 1) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ChallengerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ChallengerConfiguration, NULL) END,
                CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, NULL) END,
                ISNULL(@ExecutionMode, 'InMemory'),
                CASE WHEN @WorkQueueTopicID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueTopicID, NULL) END,
                CASE WHEN @WorkQueueSubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueSubscriptionID, NULL) END,
                CASE WHEN @RunAsUserID_Clear = 1 THEN NULL ELSE ISNULL(@RunAsUserID, NULL) END,
                CASE WHEN @RunCostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@RunCostCapUSD, NULL) END,
                ISNULL(@CostCurrency, 'USD'),
                ISNULL(@ScheduleMode, 'Cron'),
                CASE WHEN @SpreadSlotSeed_Clear = 1 THEN NULL ELSE ISNULL(@SpreadSlotSeed, NULL) END,
                ISNULL(@MissedRunPolicy, 'RunOnce')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordProcesses] WHERE [ID] = @__mj_InsertedID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Record Processes */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordProcess] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Record Processes */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: spUpdateRecordProcess
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RecordProcess
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRecordProcess]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordProcess];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordProcess]
    @ID uniqueidentifier,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @WorkType nvarchar(20) = NULL,
    @ActionID_Clear bit = 0,
    @ActionID uniqueidentifier = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @PromptID_Clear bit = 0,
    @PromptID uniqueidentifier = NULL,
    @ScopeType nvarchar(20) = NULL,
    @ScopeViewID_Clear bit = 0,
    @ScopeViewID uniqueidentifier = NULL,
    @ScopeListID_Clear bit = 0,
    @ScopeListID uniqueidentifier = NULL,
    @ScopeFilter_Clear bit = 0,
    @ScopeFilter nvarchar(MAX) = NULL,
    @OnChangeEnabled bit = NULL,
    @OnChangeInvocationType_Clear bit = 0,
    @OnChangeInvocationType nvarchar(30) = NULL,
    @OnChangeFilter_Clear bit = 0,
    @OnChangeFilter nvarchar(MAX) = NULL,
    @ScheduleEnabled bit = NULL,
    @CronExpression_Clear bit = 0,
    @CronExpression nvarchar(120) = NULL,
    @Timezone_Clear bit = 0,
    @Timezone nvarchar(100) = NULL,
    @OnDemandEnabled bit = NULL,
    @InputMapping_Clear bit = 0,
    @InputMapping nvarchar(MAX) = NULL,
    @OutputMapping_Clear bit = 0,
    @OutputMapping nvarchar(MAX) = NULL,
    @SkipUnchanged bit = NULL,
    @WatermarkStrategy_Clear bit = 0,
    @WatermarkStrategy nvarchar(20) = NULL,
    @BatchSize_Clear bit = 0,
    @BatchSize int = NULL,
    @MaxConcurrency_Clear bit = 0,
    @MaxConcurrency int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ChallengerConfiguration_Clear bit = 0,
    @ChallengerConfiguration nvarchar(MAX) = NULL,
    @RedactionModeID_Clear bit = 0,
    @RedactionModeID uniqueidentifier = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @WorkQueueTopicID_Clear bit = 0,
    @WorkQueueTopicID uniqueidentifier = NULL,
    @WorkQueueSubscriptionID_Clear bit = 0,
    @WorkQueueSubscriptionID uniqueidentifier = NULL,
    @RunAsUserID_Clear bit = 0,
    @RunAsUserID uniqueidentifier = NULL,
    @RunCostCapUSD_Clear bit = 0,
    @RunCostCapUSD decimal(18, 6) = NULL,
    @CostCurrency nvarchar(10) = NULL,
    @ScheduleMode nvarchar(30) = NULL,
    @SpreadSlotSeed_Clear bit = 0,
    @SpreadSlotSeed nvarchar(128) = NULL,
    @MissedRunPolicy nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordProcess]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [CategoryID] = CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, [CategoryID]) END,
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [Status] = ISNULL(@Status, [Status]),
        [WorkType] = ISNULL(@WorkType, [WorkType]),
        [ActionID] = CASE WHEN @ActionID_Clear = 1 THEN NULL ELSE ISNULL(@ActionID, [ActionID]) END,
        [AgentID] = CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, [AgentID]) END,
        [PromptID] = CASE WHEN @PromptID_Clear = 1 THEN NULL ELSE ISNULL(@PromptID, [PromptID]) END,
        [ScopeType] = ISNULL(@ScopeType, [ScopeType]),
        [ScopeViewID] = CASE WHEN @ScopeViewID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeViewID, [ScopeViewID]) END,
        [ScopeListID] = CASE WHEN @ScopeListID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeListID, [ScopeListID]) END,
        [ScopeFilter] = CASE WHEN @ScopeFilter_Clear = 1 THEN NULL ELSE ISNULL(@ScopeFilter, [ScopeFilter]) END,
        [OnChangeEnabled] = ISNULL(@OnChangeEnabled, [OnChangeEnabled]),
        [OnChangeInvocationType] = CASE WHEN @OnChangeInvocationType_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeInvocationType, [OnChangeInvocationType]) END,
        [OnChangeFilter] = CASE WHEN @OnChangeFilter_Clear = 1 THEN NULL ELSE ISNULL(@OnChangeFilter, [OnChangeFilter]) END,
        [ScheduleEnabled] = ISNULL(@ScheduleEnabled, [ScheduleEnabled]),
        [CronExpression] = CASE WHEN @CronExpression_Clear = 1 THEN NULL ELSE ISNULL(@CronExpression, [CronExpression]) END,
        [Timezone] = CASE WHEN @Timezone_Clear = 1 THEN NULL ELSE ISNULL(@Timezone, [Timezone]) END,
        [OnDemandEnabled] = ISNULL(@OnDemandEnabled, [OnDemandEnabled]),
        [InputMapping] = CASE WHEN @InputMapping_Clear = 1 THEN NULL ELSE ISNULL(@InputMapping, [InputMapping]) END,
        [OutputMapping] = CASE WHEN @OutputMapping_Clear = 1 THEN NULL ELSE ISNULL(@OutputMapping, [OutputMapping]) END,
        [SkipUnchanged] = ISNULL(@SkipUnchanged, [SkipUnchanged]),
        [WatermarkStrategy] = CASE WHEN @WatermarkStrategy_Clear = 1 THEN NULL ELSE ISNULL(@WatermarkStrategy, [WatermarkStrategy]) END,
        [BatchSize] = CASE WHEN @BatchSize_Clear = 1 THEN NULL ELSE ISNULL(@BatchSize, [BatchSize]) END,
        [MaxConcurrency] = CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, [MaxConcurrency]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [ChallengerConfiguration] = CASE WHEN @ChallengerConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ChallengerConfiguration, [ChallengerConfiguration]) END,
        [RedactionModeID] = CASE WHEN @RedactionModeID_Clear = 1 THEN NULL ELSE ISNULL(@RedactionModeID, [RedactionModeID]) END,
        [ExecutionMode] = ISNULL(@ExecutionMode, [ExecutionMode]),
        [WorkQueueTopicID] = CASE WHEN @WorkQueueTopicID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueTopicID, [WorkQueueTopicID]) END,
        [WorkQueueSubscriptionID] = CASE WHEN @WorkQueueSubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@WorkQueueSubscriptionID, [WorkQueueSubscriptionID]) END,
        [RunAsUserID] = CASE WHEN @RunAsUserID_Clear = 1 THEN NULL ELSE ISNULL(@RunAsUserID, [RunAsUserID]) END,
        [RunCostCapUSD] = CASE WHEN @RunCostCapUSD_Clear = 1 THEN NULL ELSE ISNULL(@RunCostCapUSD, [RunCostCapUSD]) END,
        [CostCurrency] = ISNULL(@CostCurrency, [CostCurrency]),
        [ScheduleMode] = ISNULL(@ScheduleMode, [ScheduleMode]),
        [SpreadSlotSeed] = CASE WHEN @SpreadSlotSeed_Clear = 1 THEN NULL ELSE ISNULL(@SpreadSlotSeed, [SpreadSlotSeed]) END,
        [MissedRunPolicy] = ISNULL(@MissedRunPolicy, [MissedRunPolicy]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordProcesses] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordProcesses]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] TO [cdp_Developer], [cdp_Integration]
GO

/* spUpdate Permissions for MJ: Record Processes */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordProcess] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Record Processes */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Processes
-- Item: spDeleteRecordProcess
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RecordProcess
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRecordProcess]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordProcess];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordProcess]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordProcess]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* SQL text to sync entity indexes (36 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c5343c04-ee5f-49e8-b20d-713b1c4710ba', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'IDX_AUTO_MJ_FKEY_ProcessScheduleState_ProcessRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ProcessScheduleState_ProcessRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1d6ecb9d-de1a-4377-a893-00f9daa69c03', '4D0841B0-3387-421C-B236-ABA07CF71474', 'IDX_AUTO_MJ_FKEY_ProcessRunItem_EntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4D0841B0-3387-421C-B236-ABA07CF71474' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ProcessRunItem_EntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8453b0bc-a683-48cd-851d-69f8e235ec28', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'IDX_AUTO_MJ_FKEY_RecordDigestTypeSource_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestTypeSource_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '06e967f7-8d71-4d98-ac07-891daddaff78', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'IDX_AUTO_MJ_FKEY_RecordDigestType_AgentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestType_AgentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5668b2e4-bca8-4df0-bcca-17e47e592a68', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'IDX_AUTO_MJ_FKEY_RecordDigestType_BuilderRoleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestType_BuilderRoleID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e87a42a3-6938-4737-b7bd-6befaf5f7267', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'IDX_AUTO_MJ_FKEY_RecordDigestType_PromptID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestType_PromptID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '3e032f38-35fc-4b00-b108-cd370c245a9d', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'IDX_AUTO_MJ_FKEY_RecordDigestType_ReaderRoleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestType_ReaderRoleID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8c9ea8dd-a92c-481d-9ebe-9683f8452f83', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'IDX_AUTO_MJ_FKEY_RecordDigestType_RunAsUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordDigestType_RunAsUserID');
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestType]
ON [${flyway:defaultSchema}].[RecordDigestType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestType]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestType] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestTypeSource]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestTypeSource];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestTypeSource]
ON [${flyway:defaultSchema}].[RecordDigestTypeSource]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestTypeSource]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestTypeSource] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestEpoch]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestEpoch];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestEpoch]
ON [${flyway:defaultSchema}].[RecordDigestEpoch]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestEpoch]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestEpoch] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestDocument]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestDocument];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestDocument]
ON [${flyway:defaultSchema}].[RecordDigestDocument]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestDocument]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestDocument] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigest]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigest];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigest]
ON [${flyway:defaultSchema}].[RecordDigest]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigest]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigest] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestCitation]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestCitation];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestCitation]
ON [${flyway:defaultSchema}].[RecordDigestCitation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestCitation]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestCitation] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordDigestRequest]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestRequest];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordDigestRequest]
ON [${flyway:defaultSchema}].[RecordDigestRequest]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[RecordDigestRequest]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[RecordDigestRequest] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateProcessRunItem]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateProcessRunItem];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateProcessRunItem]
ON [${flyway:defaultSchema}].[ProcessRunItem]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[ProcessRunItem]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[ProcessRunItem] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateProcessScheduleState]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateProcessScheduleState];
GO
CREATE TRIGGER [${flyway:defaultSchema}].[trgUpdateProcessScheduleState]
ON [${flyway:defaultSchema}].[ProcessScheduleState]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE [${flyway:defaultSchema}].[ProcessScheduleState]
        SET [__mj_UpdatedAt] = GETUTCDATE()
        FROM [${flyway:defaultSchema}].[ProcessScheduleState] AS _organicTable
        INNER JOIN INSERTED AS I ON _organicTable.[ID] = I.[ID];
    END
END;
GO

-- =============================================================================
-- Virtual FK Display EntityFields (CodeGen pass 2) + System Role Permissions
-- =============================================================================

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474' AND Name = N'Entity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '9E877F82-5EC6-42D1-9EA0-3CD5CBB680EA',
        '4D0841B0-3387-421C-B236-ABA07CF71474',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '4D0841B0-3387-421C-B236-ABA07CF71474'),
        N'Entity',
        N'Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND Name = N'RecordProcess'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '151997C3-B672-4044-AD83-F0907926F63B',
        '03EB8D5C-CCF8-4D63-9E6B-754225DDE817',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'),
        N'RecordProcess',
        N'Record Process',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'RecordDigestType'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '4E4E98D2-2B2B-4D1D-AF33-187554B66BCC',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'RecordDigestType',
        N'Record Digest Type',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'Entity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '4613798B-6B3C-44EC-BC82-0ADBDEF701A8',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'Entity',
        N'Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'RequestedByUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '688BA704-1ACA-4E0A-8C46-EB910DD38315',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'RequestedByUser',
        N'Requested By User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'BuiltAsUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'E68AC1C7-53D1-4053-9A77-FB55E771CF22',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'BuiltAsUser',
        N'Built As User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'AgentRun'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '9C367726-71CE-4B9B-AE6C-DC34375E82AB',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'AgentRun',
        N'Agent Run',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND Name = N'ArtifactVersion'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '98B850D7-C21E-4A6D-AD16-E514F98FDEBF',
        '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'),
        N'ArtifactVersion',
        N'Artifact Version',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND Name = N'SourceEntity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '5C89233A-7FA2-41FA-9AF4-E6402005C8A4',
        '91ED37AF-1573-4054-9BD8-0F04538CF92E',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E'),
        N'SourceEntity',
        N'Source Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = N'RecordDigestType'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '4E27E7BE-F72F-44BF-9777-93B70B7D9215',
        '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
        N'RecordDigestType',
        N'Record Digest Type',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = N'Entity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'C5357871-457C-45F2-98ED-352715B411D7',
        '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
        N'Entity',
        N'Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = N'Artifact'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'AD967D16-1640-47F5-9D38-05632A6245A0',
        '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
        N'Artifact',
        N'Artifact',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND Name = N'LatestArtifactVersion'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'DD91D9A4-BC58-473C-B4F3-98BCFDE1B07F',
        '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'),
        N'LatestArtifactVersion',
        N'Latest Artifact Version',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND Name = N'AdvancedByUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '839DD909-2B3A-4F3A-BB7F-D2FBD2BC1357',
        '07E4C260-3592-4E14-9293-D0D22BF22620',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620'),
        N'AdvancedByUser',
        N'Advanced By User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND Name = N'RequestedByUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'B01B4FEC-0BDB-4D4A-BD40-2AA02AA30774',
        '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'),
        N'RequestedByUser',
        N'Requested By User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'Entity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '783E453B-1869-42A2-B72E-1DA54C5E071E',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'Entity',
        N'Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'Agent'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '76930905-F0BD-4449-90E4-EB35476A16D6',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'Agent',
        N'Agent',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'Prompt'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '771E9C7B-E487-48B4-A619-08BD0631A106',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'Prompt',
        N'Prompt',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'RunAsUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'A39822AA-6AE1-4FC3-AA6C-6CFCDD4CCBEF',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'RunAsUser',
        N'Run As User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'ReaderRole'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '6A62ED89-4264-4F70-A877-C3F8B6C07118',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'ReaderRole',
        N'Reader Role',
        NULL,
        N'nvarchar',
        100,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND Name = N'BuilderRole'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'E89F7306-2B63-472E-918F-BF2DBCF8C5BE',
        'D734F874-B381-47FA-9F8C-8F350F67F303',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'D734F874-B381-47FA-9F8C-8F350F67F303'),
        N'BuilderRole',
        N'Builder Role',
        NULL,
        N'nvarchar',
        100,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = N'RecordDigestType'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'AA1F3C9B-65E1-4850-BD12-77039EA170A0',
        'BAFAD614-B8FF-41B9-BBBD-CD819D204479',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
        N'RecordDigestType',
        N'Record Digest Type',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND Name = N'SourceEntity'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '6A01F39E-E349-4B2A-B61F-F923302ACC3D',
        'BAFAD614-B8FF-41B9-BBBD-CD819D204479',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'),
        N'SourceEntity',
        N'Source Entity',
        NULL,
        N'nvarchar',
        510,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = N'WorkQueueTopic'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        'CB2126FB-AD68-4D9E-8958-736632447203',
        'BDE34DF9-7B59-4921-9B80-E94BC013A5BB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
        N'WorkQueueTopic',
        N'Work Queue Topic',
        NULL,
        N'nvarchar',
        400,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = N'WorkQueueSubscription'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '228DDE38-0450-464A-8374-AE37E7D4DE7E',
        'BDE34DF9-7B59-4921-9B80-E94BC013A5BB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
        N'WorkQueueSubscription',
        N'Work Queue Subscription',
        NULL,
        N'nvarchar',
        400,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityField
    WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND Name = N'RunAsUser'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityField (
        ID, EntityID, Sequence, Name, DisplayName, Description,
        Type, Length, Precision, Scale, AllowsNull, DefaultValue,
        AutoIncrement, AllowUpdateAPI, IsVirtual, RelatedEntityID,
        RelatedEntityFieldName, IsNameField, IncludeInUserSearchAPI,
        IncludeRelatedEntityNameFieldInBaseView, DefaultInView, IsPrimaryKey,
        IsUnique, RelatedEntityDisplayType
    )
    VALUES (
        '06108F86-8F1A-49BE-BAE7-87D9E689573E',
        'BDE34DF9-7B59-4921-9B80-E94BC013A5BB',
        (SELECT ISNULL(MAX(Sequence), 0) + 1 FROM [${flyway:defaultSchema}].EntityField WHERE EntityID = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'),
        N'RunAsUser',
        N'Run As User',
        NULL,
        N'nvarchar',
        200,
        0,
        0,
        1,
        NULL,
        0,
        0,
        1,
        NULL,
        NULL,
        0,
        0,
        0,
        0,
        0,
        0,
        N'Search'
    );
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityPermission
    WHERE EntityID = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND RoleID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityPermission (
        ID, EntityID, RoleID, CanCreate, CanRead, CanUpdate, CanDelete
    )
    VALUES ('CDEE6F10-9383-43AB-B933-7D142CB31946', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityPermission
    WHERE EntityID = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND RoleID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityPermission (
        ID, EntityID, RoleID, CanCreate, CanRead, CanUpdate, CanDelete
    )
    VALUES ('DC1421DF-A774-4291-BE3D-B01DEB96E664', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityPermission
    WHERE EntityID = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND RoleID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityPermission (
        ID, EntityID, RoleID, CanCreate, CanRead, CanUpdate, CanDelete
    )
    VALUES ('BA82C84B-4364-4FAA-9BDD-7C691C5A55B1', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityPermission
    WHERE EntityID = '07E4C260-3592-4E14-9293-D0D22BF22620' AND RoleID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityPermission (
        ID, EntityID, RoleID, CanCreate, CanRead, CanUpdate, CanDelete
    )
    VALUES ('FC27F2CB-CC73-43C9-9056-5D1840FA2440', '07E4C260-3592-4E14-9293-D0D22BF22620', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1);
END
GO

IF NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].EntityPermission
    WHERE EntityID = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND RoleID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].EntityPermission (
        ID, EntityID, RoleID, CanCreate, CanRead, CanUpdate, CanDelete
    )
    VALUES ('39E0BBA8-1BD1-4E1E-B627-E36887CB8D2F', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'D372EE5D-E56D-472C-B2E7-3D26B81548C1', 1, 1, 1, 1);
END
GO

-- Foreign-key indexes for Record Digest entities (MC4 compliance)

-- Index for foreign key SourceEntityID in table RecordDigestTypeSource
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestTypeSource_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestTypeSource]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestTypeSource]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestTypeSource_SourceEntityID ON [${flyway:defaultSchema}].[RecordDigestTypeSource] ([SourceEntityID]);
GO

-- Index for foreign key AdvancedByUserID in table RecordDigestEpoch
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestEpoch_AdvancedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestEpoch]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestEpoch]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AdvancedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestEpoch_AdvancedByUserID ON [${flyway:defaultSchema}].[RecordDigestEpoch] ([AdvancedByUserID]);
GO

-- Index for foreign key EntityID in table RecordDigestDocument
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestDocument_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestDocument_EntityID ON [${flyway:defaultSchema}].[RecordDigestDocument] ([EntityID]);
GO

-- Index for foreign key ArtifactID in table RecordDigestDocument
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestDocument_ArtifactID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ArtifactID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestDocument_ArtifactID ON [${flyway:defaultSchema}].[RecordDigestDocument] ([ArtifactID]);
GO

-- Index for foreign key RecordArtifactID in table RecordDigestDocument
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestDocument_RecordArtifactID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordArtifactID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestDocument_RecordArtifactID ON [${flyway:defaultSchema}].[RecordDigestDocument] ([RecordArtifactID]);
GO

-- Index for foreign key LatestArtifactVersionID in table RecordDigestDocument
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestDocument_LatestArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestDocument]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LatestArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestDocument_LatestArtifactVersionID ON [${flyway:defaultSchema}].[RecordDigestDocument] ([LatestArtifactVersionID]);
GO

-- Index for foreign key RecordDigestTypeID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_RecordDigestTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordDigestTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_RecordDigestTypeID ON [${flyway:defaultSchema}].[RecordDigest] ([RecordDigestTypeID]);
GO

-- Index for foreign key EntityID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_EntityID ON [${flyway:defaultSchema}].[RecordDigest] ([EntityID]);
GO

-- Index for foreign key RequestedByUserID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_RequestedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RequestedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_RequestedByUserID ON [${flyway:defaultSchema}].[RecordDigest] ([RequestedByUserID]);
GO

-- Index for foreign key BuiltAsUserID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_BuiltAsUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'BuiltAsUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_BuiltAsUserID ON [${flyway:defaultSchema}].[RecordDigest] ([BuiltAsUserID]);
GO

-- Index for foreign key ProcessRunID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_ProcessRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProcessRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_ProcessRunID ON [${flyway:defaultSchema}].[RecordDigest] ([ProcessRunID]);
GO

-- Index for foreign key AgentRunID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_AgentRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_AgentRunID ON [${flyway:defaultSchema}].[RecordDigest] ([AgentRunID]);
GO

-- Index for foreign key ArtifactVersionID in table RecordDigest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigest_ArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigest_ArtifactVersionID ON [${flyway:defaultSchema}].[RecordDigest] ([ArtifactVersionID]);
GO

-- Index for foreign key SourceEntityID in table RecordDigestCitation
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestCitation_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestCitation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestCitation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestCitation_SourceEntityID ON [${flyway:defaultSchema}].[RecordDigestCitation] ([SourceEntityID]);
GO

-- Index for foreign key DocumentID in table RecordDigestRequest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestRequest_DocumentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestRequest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestRequest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DocumentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestRequest_DocumentID ON [${flyway:defaultSchema}].[RecordDigestRequest] ([DocumentID]);
GO

-- Index for foreign key RecordDigestID in table RecordDigestRequest
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordDigestRequest_RecordDigestID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestRequest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordDigestRequest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordDigestID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordDigestRequest_RecordDigestID ON [${flyway:defaultSchema}].[RecordDigestRequest] ([RecordDigestID]);
GO

-- Update spDeleteEntityWithCoreDependencies for ProcessScheduleState & RecordDigestDocument FKs
-- =============================================================================
-- MemberJunction Unified Inbox v3: spDeleteEntityWithCoreDependencies FK Coverage
-- Adds InboxEntityLink.TargetEntityID (NOT NULL -> delete) to the entity-delete
-- policy stored procedure/function.
-- =============================================================================

CREATE OR ALTER PROC [${flyway:defaultSchema}].[spDeleteEntityWithCoreDependencies]
  @EntityID uniqueidentifier
AS
BEGIN
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Own the transaction only when the caller has none (CodeGen calls in autocommit; a migration
-- runner may already hold one, and its rollback then covers this proc too).
DECLARE @OwnsTransaction bit = 0;
IF @@TRANCOUNT = 0
BEGIN
    BEGIN TRANSACTION;
    SET @OwnsTransaction = 1;
END

BEGIN TRY

    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- @Handled is the policy's delete and null references. A reference marked block
    -- (Entity.ParentID), a core table added after this migration, or an FK from an app schema is
    -- reported here, before anything is deleted.
    DECLARE @blockers nvarchar(max) = N'', @probe nvarchar(max) = N'';

    DECLARE @Handled TABLE (Pair nvarchar(400) PRIMARY KEY);
    INSERT INTO @Handled (Pair) VALUES
      (N'AccessControlRule.EntityID'), (N'ActionExecutionLog.TargetEntityID'),
      (N'AIAgentContextItem.ItemEntityID'),
      (N'AIAgentExample.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposal.AppliedEntityID'),
      (N'AIAgentLearningCycleProposal.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposalSource.SourceEntityID'),
      (N'AIAgentNote.PrimaryScopeEntityID'),
      (N'AIAgentRun.PrimaryScopeEntityID'), (N'AIAgentSession.LinkedEntityID'),
      (N'ApplicationEntity.EntityID'), (N'ArchiveConfigurationEntity.EntityID'),
      (N'ArchiveRunDetail.EntityID'), (N'Artifact.DelegateEntityID'), (N'AuditLog.EntityID'),
      (N'CalendarEventLink.EntityID'),
      (N'ClusterAnalysis.EntityID'), (N'CompanyIntegrationEntityMap.EntityID'),
      (N'CompanyIntegrationRecordMap.EntityID'), (N'CompanyIntegrationRunDetail.EntityID'),
      (N'ContentSource.EntityID'), (N'Conversation.LinkedEntityID'), (N'ConversationDetail.SourceEntityID'), (N'DataContextItem.EntityID'),
      (N'DatasetItem.EntityID'), (N'DuplicateRun.EntityID'), (N'EntityAction.EntityID'),
      (N'EntityAction.ScopeEntityID'), (N'EntityAIAction.EntityID'), (N'EntityAIAction.OutputEntityID'),
      (N'EntityAlternateBaseView.EntityID'), (N'EntityCommunicationMessageType.EntityID'),
      (N'EntityDocument.EntityID'), (N'EntityField.EntityID'), (N'EntityField.RelatedEntityID'),
      (N'EntityFormContribution.EntityID'), (N'EntityFormContribution.RelatedEntityID'),
      (N'EntityAccessPolicy.EntityID'), (N'EntityAccessPolicy.SourceEntityID'),
      (N'EntityFormOverride.EntityID'), (N'EntityIndex.EntityID'), (N'EntityOrganicKey.EntityID'),
      (N'EntityOrganicKeyRelatedEntity.RelatedEntityID'), (N'EntityPermission.EntityID'),
      (N'EntityRecordDocument.EntityID'), (N'EntityRelationship.EntityID'),
      (N'EntityRelationship.RelatedEntityID'), (N'EntitySetting.EntityID'),
      (N'EntityUniqueKey.EntityID'), (N'FeatureValue.EntityID'), (N'FieldSuggestion.EvidenceEntityID'),
      (N'FileEntityRecordLink.EntityID'), (N'FormChromeRule.EntityID'),
      (N'FormChromeRule.RelatedEntityID'), (N'GeneratedCode.LinkedEntityID'),
      (N'GraphEdge.SourceEntityID'), (N'GraphEdge.TargetEntityID'), (N'GraphEdgeTypeEndpoint.EntityID'),
      (N'GraphLink.EntityID'),
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InboxEntityLink.TargetEntityID'), (N'InteractionLink.EntityID'),
      (N'List.EntityID'), (N'MaterializedResult.GeneratedEntityID'),
      (N'MaterializedResult.SourceEntityID'), (N'Meeting.SourceEntityID'), (N'MetadataOverride.EntityID'), (N'MLModelScoringBinding.TargetEntityID'),
      (N'MLScoringRun.ScopeEntityID'), (N'MLTrainingPipeline.TargetEntityID'),
      (N'NotetakerSession.HostEntityID'), (N'NotetakerSessionParticipant.ParticipantEntityID'), (N'NotetakerType.TargetEntityID'), (N'PrincipalGroupMember.PrincipalHierarchyEntityID'), (N'PrincipalGroupMember.SourceEntityID'), (N'ProcessRunDetail.EntityID'), (N'ProcessRun.EntityID'),
      (N'QueryEntity.EntityID'), (N'QueryField.SourceEntityID'),
      (N'RecommendationItem.DestinationEntityID'), (N'Recommendation.SourceEntityID'),
      (N'RecordAccessGrant.EntityID'), (N'RecordAccessGrant.SourceEntityID'),
      (N'RecordArtifact.EntityID'),
      (N'RecordHierarchyClosure.EntityID'),
      (N'Brand.EntityID'), (N'CommunicationEndpoint.OwnerPrincipalEntityID'),
      (N'EngagementEvent.PrincipalEntityID'), (N'EngagementEvent.SourceEntityID'),
      (N'Graph.ScopeEntityID'), (N'PublicEndpoint.ResourceEntityID'),
      (N'SplitTest.OwnerEntityID'), (N'SplitTestAssignment.EntityID'),
      (N'Visitor.PrincipalEntityID'), (N'WorkflowEnrollment.SubjectEntityID'),
      (N'RecordChange.EntityID'), (N'RecordCloneLogItem.EntityID'), (N'RecordCloneLog.RootEntityID'),
      (N'RecordGeoCode.EntityID'), (N'RecordLink.SourceEntityID'), (N'RecordLink.TargetEntityID'),
      (N'RecordMergeLog.EntityID'), (N'RecordProcess.EntityID'), (N'RecordProcessWatermark.EntityID'),
      (N'ResourceType.CategoryEntityID'), (N'ResourceType.EntityID'),
      (N'RubricEvaluation.ContextEntityID'), (N'RubricEvaluation.SubjectEntityID'),
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedNotificationTarget.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
      (N'ScopedPromptPart.PrimaryScopeEntityID'), (N'SearchScopeEntity.EntityID'),
      (N'SignatureRequest.EntityID'), (N'SystemEvent.EntityID'), (N'TaggedItem.EntityID'),
      (N'TagScope.ScopeEntityID'), (N'TemplateParam.EntityID'), (N'TestRun.TargetLogEntityID'),
      (N'Transcript.HostEntityID'), (N'TranscriptSegment.SpeakerEntityID'),
      (N'UserApplicationEntity.EntityID'), (N'UserConnectedAccountBinding.TargetEntityID'), (N'UserFavorite.EntityID'), (N'User.LinkedEntityID'),
      (N'UserRecordLog.EntityID'), (N'UserViewCategory.EntityID'), (N'UserView.EntityID'),
      (N'VersionLabel.EntityID'), (N'VersionLabelItem.EntityID'), (N'WorkActivity.SourceEntityID'),
      (N'CommunicationEndpointPrincipal.EntityID'), (N'CommunicationLog.EntityID'),
      (N'CommunicationPrincipal.EntityID'), (N'CommunicationPrincipalPreference.EntityID'),
      (N'CommunicationSenderType.EntityID'), (N'CommunicationSuppression.EntityID');

    -- FOR XML PATH concatenation is deterministic (the += accumulator idiom is not). Only enabled
    -- NO_ACTION FKs can block the final DELETE; CASCADE / SET NULL / SET DEFAULT and disabled FKs
    -- are cleared or ignored by SQL Server itself.
    SELECT @probe = (
        SELECT DISTINCT
             N' UNION ALL SELECT ''' + REPLACE(SCHEMA_NAME(pt.schema_id) + '.' + pt.name + '.' + pc.name, '''', '''''')
           + N''' WHERE EXISTS (SELECT 1 FROM ' + QUOTENAME(SCHEMA_NAME(pt.schema_id)) + N'.' + QUOTENAME(pt.name)
           + N' WHERE ' + QUOTENAME(pc.name) + N' = @EntityID)'
        FROM sys.foreign_keys fk
        JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
             AND rt.name = 'Entity' AND SCHEMA_NAME(rt.schema_id) = '${flyway:defaultSchema}'
        JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
        JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
        WHERE fk.delete_referential_action = 0
          AND fk.is_disabled = 0
          AND NOT (SCHEMA_NAME(pt.schema_id) = '${flyway:defaultSchema}'
                   AND pt.name + '.' + pc.name IN (SELECT Pair FROM @Handled))
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)');

    IF LEN(ISNULL(@probe, N'')) > 0
    BEGIN
        DECLARE @found TABLE (Ref nvarchar(400));
        SET @probe = N'SELECT Ref FROM (SELECT CAST(NULL AS nvarchar(400)) Ref WHERE 1=0' + @probe + N') q;';
        INSERT INTO @found (Ref) EXEC sp_executesql @probe, N'@EntityID uniqueidentifier', @EntityID = @EntityID;

        SELECT @blockers = STUFF((SELECT N', ' + Ref FROM @found ORDER BY Ref FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');

        IF @blockers IS NOT NULL AND @blockers <> N''
        BEGIN
            DECLARE @msg nvarchar(2048) = N'Cannot delete entity ' + CAST(@EntityID AS nvarchar(50))
                + N': rows still reference it through foreign keys this procedure does not clear ('
                + LEFT(@blockers, 1600) + N'). Clear them first. Nothing has been deleted.';
            THROW 50000, @msg, 1;
        END
    END

    -- ── Rows this proc deletes that other rows can reference: capture their IDs up front ──
    -- (Taken before any delete, so every child statement below sees the full parent set.)
    DECLARE @EntityFieldIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityFieldIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;

    DECLARE @EntityIndexIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityIndexIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewCategoryIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewCategoryIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    DECLARE @ListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    DECLARE @CommunicationSuppressionListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommunicationSuppressionListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppressionList] WHERE [ListID] IN (SELECT ID FROM @ListIDs);

    DECLARE @EntityDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    DECLARE @EntityRecordDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityRecordDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityRecordDocument]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRun]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRunDetail]
        WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);

    DECLARE @EntityActionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityActionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAction]
        WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    DECLARE @AlternateBaseViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AlternateBaseViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;

    DECLARE @MessageTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MessageTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2: rows keyed to a record of this entity
    DECLARE @CommsPrincipalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPrincipalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    DECLARE @CommsPreferenceIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPreferenceIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;

    DECLARE @CommsSuppressionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    INSERT INTO @CommsSuppressionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppression]
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;

    DECLARE @OrganicKeyIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @OrganicKeyIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationEntityMapIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationEntityMapIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @PipelineIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @PipelineIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;

    DECLARE @MLModelIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MLModelIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);

    DECLARE @ProcessRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProcessRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @RecommendationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecommendationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    DECLARE @RecordCloneLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordCloneLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;

    DECLARE @RecordMergeLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordMergeLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    DECLARE @RecordProcessIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordProcessIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;

    DECLARE @RubricEvaluationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RubricEvaluationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    DECLARE @ResourceTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ResourceTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    DECLARE @AgentNoteIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentNoteIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @AgentExampleIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentExampleIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @ScopedPromptPartIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ScopedPromptPartIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @GraphEdgeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @GraphEdgeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[GraphEdge]
        WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;

    DECLARE @ProposalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProposalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [PrimaryScopeEntityID] = @EntityID;

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Record Access Framework: provenance grants, memberships, closures, and policies (DELETE SourceEntityID before NULL PrincipalHierarchyEntityID) ──
    DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[PrincipalGroupMember] WHERE [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAccessPolicy] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE [${flyway:defaultSchema}].[PrincipalGroupMember] SET [PrincipalHierarchyEntityID] = NULL WHERE [PrincipalHierarchyEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedEntityID] = NULL, [AppliedRecordID] = NULL WHERE [AppliedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentRun] SET [PrimaryScopeEntityID] = NULL WHERE [PrimaryScopeEntityID] = @EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE [${flyway:defaultSchema}].[AIAgentSession] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Artifact] SET [DelegateEntityID] = NULL, [DelegateRecordID] = NULL WHERE [DelegateEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AuditLog] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ClusterAnalysis] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE [${flyway:defaultSchema}].[CommunicationLog] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSenderType] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE [${flyway:defaultSchema}].[Conversation] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL, [AnchorType] = NULL, [AnchorKey] = NULL, [AnchorMetadata] = NULL WHERE [LinkedEntityID] = @EntityID;
    -- CK_ConversationDetail_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[ConversationDetail] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE [${flyway:defaultSchema}].[EntityField] SET [RelatedEntityID] = NULL WHERE [RelatedEntityID] = @EntityID;
    -- CK_FieldSuggestion_EvidencePair: clear EvidenceRecordID and EvidencePassageRef with EvidenceEntityID
    UPDATE [${flyway:defaultSchema}].[FieldSuggestion] SET [EvidenceEntityID] = NULL, [EvidenceRecordID] = NULL, [EvidencePassageRef] = NULL WHERE [EvidenceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSessionParticipant] SET [ParticipantEntityID] = NULL, [ParticipantRecordID] = NULL WHERE [ParticipantEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerType] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Transcript] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TranscriptSegment] SET [SpeakerEntityID] = NULL, [SpeakerRecordID] = NULL WHERE [SpeakerEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[GeneratedCode] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[IdentityClaim] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [GeneratedEntityID] = NULL WHERE [GeneratedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Meeting] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MetadataOverride] SET [EntityID] = NULL, [Status] = N'Orphaned', [ValidationErrorMessage] = N'Target entity was retired.', [LastCoreChangeDetectedAt] = GETUTCDATE() WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE [${flyway:defaultSchema}].[ResourceType] SET [CategoryEntityID] = NULL WHERE [CategoryEntityID] = @EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [ContextEntityID] = NULL, [ContextRecordID] = NULL WHERE [ContextEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SignatureRequest] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE [${flyway:defaultSchema}].[SystemEvent] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TemplateParam] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TestRun] SET [TargetLogEntityID] = NULL WHERE [TargetLogEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[User] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[VersionLabel] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_WorkActivity_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[WorkActivity] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [ConsolidatedIntoNoteID] = NULL WHERE [ConsolidatedIntoNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AISkill] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [SupersedesProposalID] = NULL WHERE [SupersedesProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedNoteID] = NULL WHERE [AppliedNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedGraphEdgeID] = NULL WHERE [AppliedGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    UPDATE [${flyway:defaultSchema}].[ErrorLog] SET [CompanyIntegrationRunDetailID] = NULL WHERE [CompanyIntegrationRunDetailID] IN (SELECT ID FROM @IntegrationRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [EntityActionID] = NULL WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    UPDATE [${flyway:defaultSchema}].[EntityCommunicationMessageType] SET [CommunicationPrincipalID] = NULL WHERE [CommunicationPrincipalID] IN (SELECT ID FROM @CommsPrincipalIDs);
    UPDATE [${flyway:defaultSchema}].[EntityAlternateBaseView] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[QueryEntity] SET [AlternateBaseViewID] = NULL WHERE [AlternateBaseViewID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityDocumentID] = NULL WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[ContentItem] SET [EntityRecordDocumentID] = NULL WHERE [EntityRecordDocumentID] IN (SELECT ID FROM @EntityRecordDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[DuplicateRun] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeListID] = NULL WHERE [ScopeListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [CommunicationSuppressionListID] = NULL WHERE [CommunicationSuppressionListID] IN (SELECT ID FROM @CommunicationSuppressionListIDs);
    UPDATE [${flyway:defaultSchema}].[SplitTest] SET [HoldoutListID] = NULL WHERE [HoldoutListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[SplitTestVariant] SET [TargetListID] = NULL WHERE [TargetListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[WorkflowEnrollment] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [ResultingModelID] = NULL WHERE [ResultingModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [ProcessRunDetailID] = NULL WHERE [ProcessRunDetailID] IN (SELECT ID FROM @ProcessRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[RecordChange] SET [RestoredFromID] = NULL
        WHERE [RestoredFromID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    UPDATE [${flyway:defaultSchema}].[DuplicateRunDetailMatch] SET [RecordMergeLogID] = NULL WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValueCache] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MagicLinkInvite] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[UserNotification] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [SupersedesEvaluationID] = NULL WHERE [SupersedesEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    UPDATE [${flyway:defaultSchema}].[UserView] SET [CategoryID] = NULL WHERE [CategoryID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[UserViewCategory] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [ViewID] = NULL WHERE [ViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[EntityRelationship] SET [DisplayUserViewID] = NULL WHERE [DisplayUserViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[List] SET [SourceViewID] = NULL WHERE [SourceViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeViewID] = NULL WHERE [ScopeViewID] IN (SELECT ID FROM @UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields and indexes: values, permissions, and index fields first; EntityField rows go last, just before Entity
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldValue] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldPermission] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndexField]
        WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs)
           OR [EntityIndexID] IN (SELECT ID FROM @EntityIndexIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityFieldID] = NULL WHERE [SourceEntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM [${flyway:defaultSchema}].[UserViewRunDetail] WHERE [UserViewRunID] IN (SELECT ID FROM @UserViewRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    -- Lists
    DELETE FROM [${flyway:defaultSchema}].[ListDetail] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListInvitation] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListShare] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppressionList] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch] WHERE [DuplicateRunDetailID] IN (SELECT ID FROM @DuplicateRunDetailIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetail] WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRun] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    -- Entity documents
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentRun] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentSetting] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityRecordDocument] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM [${flyway:defaultSchema}].[EntityActionFilter] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionInvocation] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionParam] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityAction] WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    -- Communication message types
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationField] WHERE [EntityCommunicationMessageTypeID] IN (SELECT ID FROM @MessageTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless this session key is set.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationConsentAuditLog]
        WHERE [CommunicationPrincipalPreferenceID] IN (SELECT ID FROM @CommsPreferenceIDs)
           OR [CommunicationSuppressionID] IN (SELECT ID FROM @CommsSuppressionIDs);
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [EntityID] = NULL, [RecordID] = NULL
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NOT NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppression] WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationEndpointPrincipal] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    -- Organic keys
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKeyRelatedEntity] WHERE [RelatedEntityID] = @EntityID OR [EntityOrganicKeyID] IN (SELECT ID FROM @OrganicKeyIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    -- Company integrations
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationFieldMap] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationSyncWatermark] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRecordMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [SignOffID] = NULL WHERE [SignOffID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs))));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [ReplacesModelID] = NULL WHERE [ReplacesModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs)));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [Source] = N'Model' AND [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [MLModelID] = NULL WHERE [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLOutputBinding] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLScoringRun] SET [MLModelScoringBindingID] = NULL WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLMonitoringResult] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLMonitoringResult] SET [ChallengerRunID] = NULL WHERE [ChallengerRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID;

    -- Record processes and feature values
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeaturePipelineVersion] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcessWatermark] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[ProcessScheduleState] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    -- Recommendations
    DELETE FROM [${flyway:defaultSchema}].[RecommendationItem] WHERE [DestinationEntityID] = @EntityID OR [RecommendationID] IN (SELECT ID FROM @RecommendationIDs);
    DELETE FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem] WHERE [EntityID] = @EntityID
        OR [RecordChangeID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLogItem] WHERE [EntityID] = @EntityID OR [RecordCloneLogID] IN (SELECT ID FROM @RecordCloneLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeDeletionLog] WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    -- Rubric evaluations of this entity's records
    UPDATE [${flyway:defaultSchema}].[SplitTestRunScore] SET [RubricEvaluationID] = NULL WHERE [RubricEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluationScore] WHERE [EvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM [${flyway:defaultSchema}].[ResourceLink] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourcePermission] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[WorkspaceItem] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [ItemEntityID] = @EntityID
           OR [AgentNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [AgentExampleID] IN (SELECT ID FROM @AgentExampleIDs)
           OR [ScopedPromptPartID] IN (SELECT ID FROM @ScopedPromptPartIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceEntityID] = @EntityID
           OR [ProposalID] IN (SELECT ID FROM @ProposalIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNoteSource]
        WHERE [NoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentProposalBlindReview]
        WHERE [ProposalID] IN (SELECT ID FROM @ProposalIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationTarget] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE [${flyway:defaultSchema}].[Dataset] SET [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] IN (SELECT [DatasetID] FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    -- Rows with no dependents of their own
    DELETE FROM [${flyway:defaultSchema}].[AccessControlRule] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveConfigurationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveRunDetail] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [CalendarEventLinkID] = NULL WHERE [CalendarEventLinkID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAIAction] WHERE [EntityID] = @EntityID OR [OutputEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormContribution] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormOverride] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityPermission] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FileEntityRecordLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FormChromeRule] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdge] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdgeTypeEndpoint] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[IntegrationURLFormat] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InteractionLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[QueryEntity] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[RecordDigestDocument] SET [RecordArtifactID] = NULL WHERE [RecordArtifactID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordGeoCode] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordLink] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SearchScopeEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TaggedItem] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TagScope] WHERE [ScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserConnectedAccountBinding] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserFavorite] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserRecordLog] WHERE [EntityID] = @EntityID;

    -- Marketing Core Primitives & MJ Pages
    UPDATE [${flyway:defaultSchema}].[Brand] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationEndpoint] SET [OwnerPrincipalEntityID] = NULL, [OwnerPrincipalRecordID] = NULL WHERE [OwnerPrincipalEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[EngagementEvent] SET [PrincipalEntityID] = NULL, [PrincipalRecordID] = NULL WHERE [PrincipalEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[EngagementEvent] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Graph] SET [ScopeEntityID] = NULL, [ScopeRecordID] = NULL WHERE [ScopeEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SplitTest] SET [OwnerEntityID] = NULL, [OwnerRecordID] = NULL WHERE [OwnerEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Visitor] SET [PrincipalEntityID] = NULL, [PrincipalRecordID] = NULL WHERE [PrincipalEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[PublicEndpoint] WHERE [ResourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SplitTestRunScore] WHERE [ObservationID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestRunObservation] WHERE [SplitTestAssignmentID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID));
    DELETE FROM [${flyway:defaultSchema}].[SplitTestRunObservation] WHERE [SplitTestAssignmentID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[WorkflowEnrollment] WHERE [SubjectEntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InboxEntityLink] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[Entity] WHERE [ID] = @EntityID;

    IF @OwnsTransaction = 1 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    -- Never leave the audit-erase key set on a pooled connection.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    IF @OwnsTransaction = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH
END
GO

