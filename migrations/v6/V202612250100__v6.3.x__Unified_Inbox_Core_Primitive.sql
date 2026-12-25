-- =============================================================================
-- MemberJunction Unified Inbox v3 — Core Primitive Schema Migration (Final DDL)
-- Target file: migrations/v6/V202612250100__v6.3.x__Unified_Inbox_Core_Primitive.sql
-- Paired PG:   migrations-pg/v6/V202612250100__v6.3.x__Unified_Inbox_Core_Primitive.pg.sql
--              (generated deterministically via `mj migrate convert --split --bake-codegen`)
--
-- Conventions enforced (migrations/CLAUDE.md & .mj-standards.json):
--   - Plain DDL + sp_addextendedproperty only (no IF OBJECT_ID / existence guards).
--   - COLLATE SQL_Latin1_General_CP1_CI_AS on every NVARCHAR column.
--   - Human-readable spaced CHECK values (readable-status-values standard).
--   - UNIQUEIDENTIFIER PKs with DEFAULT (NEWSEQUENTIALID()).
--   - __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes owned by CodeGen.
--   - Only composite / unique / filtered indexes authored here.
--   - All 4 plugin axes modeled uniformly as MJ Type Tables + @RegisterClass:
--       1. InboxChannelType     (BaseInboxChannelProvider)
--       2. InboxEntityResolver  (BaseInboxEntityResolver)
--       3. InboxPromotionSink   (BaseInboxPromotionSink)
--       4. InboxAgentExtension  (BaseInboxAgentExtension — strictly above primitive)
--   - Hierarchical Org + User categories modeled in InboxCategory (MJ: Inbox Categories).
--   - Thread tagging uses MJ's native MJ: Tags & MJ: Tagged Items (zero TagsJSON blob).
--   - Polymorphic FK: InboxEntityLink.TargetRecordID -> TargetEntityID declared in metadata.
--   - Operational tables configured with TrackRecordChanges=0, AllowCaching=0,
--     and strict principal/owner RLS in the CodeGen/metadata tail.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. InboxChannelType (MJ: Inbox Channel Types) — Axis 1 Plugin Registry
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxChannelType] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxChannelType_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]                       NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DisplayName]                NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]                NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DriverClass]                NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Category]                   NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxChannelType_Category] DEFAULT (N'First Party'),
    [AuthMode]                   NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxChannelType_AuthMode] DEFAULT (N'OAuth Delegated'),
    [UserConnectedAccountTypeID] UNIQUEIDENTIFIER NULL,
    [CapabilitiesJSON]           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Icon]                       NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [BrandToken]                 NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DefaultRetentionDays]       INT NOT NULL
        CONSTRAINT [DF_InboxChannelType_DefaultRetentionDays] DEFAULT (90),
    [MaxCacheDays]               INT NOT NULL
        CONSTRAINT [DF_InboxChannelType_MaxCacheDays] DEFAULT (180),
    [ProviderDocsURL]            NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                   BIT NOT NULL
        CONSTRAINT [DF_InboxChannelType_IsActive] DEFAULT (1),
    CONSTRAINT [PK_InboxChannelType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxChannelType_Name] UNIQUE ([Name]),
    CONSTRAINT [UQ_InboxChannelType_DriverClass] UNIQUE ([DriverClass]),
    CONSTRAINT [FK_InboxChannelType_UserConnectedAccountType]
        FOREIGN KEY ([UserConnectedAccountTypeID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccountType]([ID]),
    CONSTRAINT [CK_InboxChannelType_Category]
        CHECK ([Category] IN (N'First Party', N'Open App', N'Custom')),
    CONSTRAINT [CK_InboxChannelType_AuthMode]
        CHECK ([AuthMode] IN (N'OAuth Delegated', N'OAuth Org Scoped', N'Native MJ Auth', N'Socket App Token', N'Local Fixture', N'Custom')),
    CONSTRAINT [CK_InboxChannelType_DefaultRetentionDays]
        CHECK ([DefaultRetentionDays] >= 0),
    CONSTRAINT [CK_InboxChannelType_MaxCacheDays]
        CHECK ([MaxCacheDays] >= 0)
);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Metadata type table registering first-party, OpenApp, and custom Unified Inbox channel provider plugins resolved via ClassFactory(BaseInboxChannelProvider, DriverClass).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical unique name of the inbox channel type (e.g., Outlook, Teams Delegated Chat, MJ Collaboration, BizApps Community Forum).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-facing label rendered in the Inbox navigation rail and Connected Accounts registry.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'DisplayName';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional administrative description of this channel plugin and its operating characteristics.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'ClassFactory registration key implementing BaseInboxChannelProvider via @RegisterClass.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'DriverClass';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Origin category of the channel plugin: First Party, Open App, or Custom.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'Category';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Authentication model required by this channel: OAuth Delegated, OAuth Org Scoped, Native MJ Auth, Socket App Token, Local Fixture, or Custom.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'AuthMode';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON capability contract declaring channel shape, read-state granularity, push transport, cache policy, deletion semantics, and external audience awareness.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'CapabilitiesJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'FontAwesome icon class or semantic channel icon identifier displayed in Inbox surfaces.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'Icon';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'CSS semantic design token name (e.g., --mj-inbox-channel-outlook) for tasteful channel micro-accenting.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'BrandToken';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Default encrypted body cache retention window in days (0 for native no-cache MJ channels).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'DefaultRetentionDays';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Hard ceiling on body cache retention in days enforced by provider policy or terms of service.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'MaxCacheDays';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Documentation URL for configuring or extending this channel provider.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'ProviderDocsURL';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this channel type is active and available for account provisioning and sync.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxChannelType',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 2. InboxAccount (MJ: Inbox Accounts)
--    Ties directly to My Connected Accounts (UserConnectedAccountID) or
--    Org-Shared Credentials (CredentialID) or Native Virtual MJ channels.
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxAccount] (
    [ID]                     UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxAccount_ID] DEFAULT (NEWSEQUENTIALID()),
    [ChannelTypeID]          UNIQUEIDENTIFIER NOT NULL,
    [OwnerUserID]            UNIQUEIDENTIFIER NULL,
    [UserConnectedAccountID] UNIQUEIDENTIFIER NULL,
    [CredentialID]           UNIQUEIDENTIFIER NULL,
    [AccountScope]           NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxAccount_AccountScope] DEFAULT (N'Personal'),
    [DisplayLabel]           NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [AddressOrHandle]        NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SyncCursorJSON]         NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SyncPolicyJSON]         NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HealthStatus]           NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxAccount_HealthStatus] DEFAULT (N'Healthy'),
    [LastSyncError]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LastSyncedAt]           DATETIMEOFFSET NULL,
    [IsActive]               BIT NOT NULL
        CONSTRAINT [DF_InboxAccount_IsActive] DEFAULT (1),
    CONSTRAINT [PK_InboxAccount] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_InboxAccount_ChannelType]
        FOREIGN KEY ([ChannelTypeID]) REFERENCES [${flyway:defaultSchema}].[InboxChannelType]([ID]),
    CONSTRAINT [FK_InboxAccount_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxAccount_UserConnectedAccount]
        FOREIGN KEY ([UserConnectedAccountID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID]),
    CONSTRAINT [FK_InboxAccount_Credential]
        FOREIGN KEY ([CredentialID]) REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [CK_InboxAccount_AccountScope]
        CHECK ([AccountScope] IN (N'Personal', N'Org Shared', N'Native Virtual')),
    CONSTRAINT [CK_InboxAccount_HealthStatus]
        CHECK ([HealthStatus] IN (N'Healthy', N'Reauth Required', N'Throttled', N'Disconnected')),
    CONSTRAINT [CK_InboxAccount_OwnerRequiredForPersonal]
        CHECK ([AccountScope] <> N'Personal' OR [OwnerUserID] IS NOT NULL)
);
GO

CREATE NONCLUSTERED INDEX [IX_InboxAccount_OwnerUserID_IsActive]
    ON [${flyway:defaultSchema}].[InboxAccount] ([OwnerUserID], [IsActive])
    WHERE [OwnerUserID] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxAccount_ConnectedAccount_ChannelType]
    ON [${flyway:defaultSchema}].[InboxAccount] ([UserConnectedAccountID], [ChannelTypeID])
    WHERE [UserConnectedAccountID] IS NOT NULL;
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'User-owned, org-shared, or native virtual channel accounts bound into the Unified Inbox sync spine. Ties directly to MJ: User Connected Accounts when using delegated OAuth; never stores raw OAuth tokens.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Ownership scope of the account: Personal (owner-only), Org Shared (RBAC-governed shared mailbox/queue), or Native Virtual (native MJ Collaboration/OpenApp).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'AccountScope';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-readable label shown in the Inbox left rail and compose account selector.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'DisplayLabel';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Email address, workspace handle, or virtual channel identifier for this account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'AddressOrHandle';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Provider-specific incremental delta sync cursor or watermark JSON.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'SyncCursorJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Per-account sync options JSON (read-sync clamp, folder allowlist, local fixture path/source kind, cache TTL override).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'SyncPolicyJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Current sync health status: Healthy, Reauth Required, Throttled, or Disconnected.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'HealthStatus';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Sanitized diagnostic error from the most recent failed sync attempt, if any.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'LastSyncError';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp with offset of the last successful incremental sync.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'LastSyncedAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this connected inbox account is active and participating in sync and stream queries.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 3. InboxCategory (MJ: Inbox Categories)
--    Hierarchical standard (OwnerUserID IS NULL) and user-custom
--    (OwnerUserID IS NOT NULL) inbox categories dynamically injected into the
--    swappable `Inbox: Categorize & Prioritize Message` AI prompt.
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxCategory] (
    [ID]          UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxCategory_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]        NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ParentID]    UNIQUEIDENTIFIER NULL,
    [Icon]        NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ColorToken]  NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SortOrder]   INT NOT NULL
        CONSTRAINT [DF_InboxCategory_SortOrder] DEFAULT (0),
    [OwnerUserID] UNIQUEIDENTIFIER NULL,
    CONSTRAINT [PK_InboxCategory] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_InboxCategory_Parent]
        FOREIGN KEY ([ParentID]) REFERENCES [${flyway:defaultSchema}].[InboxCategory]([ID]),
    CONSTRAINT [FK_InboxCategory_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID])
);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxCategory_OrgName]
    ON [${flyway:defaultSchema}].[InboxCategory] ([Name])
    WHERE [OwnerUserID] IS NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxCategory_UserName]
    ON [${flyway:defaultSchema}].[InboxCategory] ([OwnerUserID], [Name])
    WHERE [OwnerUserID] IS NOT NULL;
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Hierarchical metadata table of standard org/BizApp-shipped (OwnerUserID IS NULL) and user-custom (OwnerUserID IS NOT NULL) Inbox triage categories, injected dynamically into the swappable triage AI prompt.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Display name of the inbox category (e.g., Action Required, Waiting On, Member Inquiry, Deal / Renewal).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Classification criteria and description passed to triage rules and prompts so categorization stays crisp and consistent.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'FontAwesome icon class rendered beside this category in filters and badges.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory',
    @level2type = N'COLUMN', @level2name = N'Icon';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Semantic CSS design token name (e.g., --mj-status-warning, --mj-brand-primary) used for category accents.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory',
    @level2type = N'COLUMN', @level2name = N'ColorToken';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Display sort order within the category list (lower appears first).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxCategory',
    @level2type = N'COLUMN', @level2name = N'SortOrder';
GO

-- -----------------------------------------------------------------------------
-- 4. InboxThread (MJ: Inbox Threads)
--    Unified principal-scoped conversation/thread header across all channels.
--    References InboxCategory via TriageCategoryID.
--    Uses MJ native MJ: Tags & MJ: Tagged Items for tagging (zero TagsJSON).
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxThread] (
    [ID]                       UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxThread_ID] DEFAULT (NEWSEQUENTIALID()),
    [AccountID]                UNIQUEIDENTIFIER NOT NULL,
    [OwnerUserID]              UNIQUEIDENTIFIER NOT NULL,
    [ProviderThreadID]         NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Subject]                  NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Snippet]                  NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LastMessageAt]            DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_InboxThread_LastMessageAt] DEFAULT (SYSDATETIMEOFFSET()),
    [UnreadCount]              INT NOT NULL
        CONSTRAINT [DF_InboxThread_UnreadCount] DEFAULT (0),
    [MessageCount]             INT NOT NULL
        CONSTRAINT [DF_InboxThread_MessageCount] DEFAULT (0),
    [IsRead]                   BIT NOT NULL
        CONSTRAINT [DF_InboxThread_IsRead] DEFAULT (0),
    [IsArchived]               BIT NOT NULL
        CONSTRAINT [DF_InboxThread_IsArchived] DEFAULT (0),
    [IsStarred]                BIT NOT NULL
        CONSTRAINT [DF_InboxThread_IsStarred] DEFAULT (0),
    [NeedsReply]               BIT NOT NULL
        CONSTRAINT [DF_InboxThread_NeedsReply] DEFAULT (0),
    [SnoozedUntil]             DATETIMEOFFSET NULL,
    [IsExternalAudience]       BIT NOT NULL
        CONSTRAINT [DF_InboxThread_IsExternalAudience] DEFAULT (0),
    [ExternalParticipantsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AssignedUserID]           UNIQUEIDENTIFIER NULL,
    [CollapsedCount]           INT NOT NULL
        CONSTRAINT [DF_InboxThread_CollapsedCount] DEFAULT (0),
    [TriageCategoryID]         UNIQUEIDENTIFIER NULL,
    [TriagePriority]           NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [TriageSummary]            NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [TriagePromptRunID]        UNIQUEIDENTIFIER NULL,
    [PromotionState]           NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxThread_PromotionState] DEFAULT (N'None'),
    [DeletionState]            NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxThread_DeletionState] DEFAULT (N'Active'),
    [FirstConfirmAt]           DATETIMEOFFSET NULL,
    [LegalHold]                BIT NOT NULL
        CONSTRAINT [DF_InboxThread_LegalHold] DEFAULT (0),
    [Status]                   NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxThread_Status] DEFAULT (N'Open'),
    CONSTRAINT [PK_InboxThread] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxThread_Account_ProviderThread] UNIQUE ([AccountID], [ProviderThreadID]),
    CONSTRAINT [FK_InboxThread_Account]
        FOREIGN KEY ([AccountID]) REFERENCES [${flyway:defaultSchema}].[InboxAccount]([ID]),
    CONSTRAINT [FK_InboxThread_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxThread_AssignedUser]
        FOREIGN KEY ([AssignedUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxThread_TriageCategory]
        FOREIGN KEY ([TriageCategoryID]) REFERENCES [${flyway:defaultSchema}].[InboxCategory]([ID]),
    CONSTRAINT [FK_InboxThread_TriagePromptRun]
        FOREIGN KEY ([TriagePromptRunID]) REFERENCES [${flyway:defaultSchema}].[AIPromptRun]([ID]),
    CONSTRAINT [CK_InboxThread_TriagePriority]
        CHECK ([TriagePriority] IN (N'Urgent', N'High', N'Normal', N'Low')),
    CONSTRAINT [CK_InboxThread_PromotionState]
        CHECK ([PromotionState] IN (N'None', N'Private Link', N'Shared Snapshot')),
    CONSTRAINT [CK_InboxThread_DeletionState]
        CHECK ([DeletionState] IN (N'Active', N'Hidden Pending Confirm', N'Purged')),
    CONSTRAINT [CK_InboxThread_Status]
        CHECK ([Status] IN (N'Open', N'Archived', N'Snoozed', N'Trash')),
    CONSTRAINT [CK_InboxThread_UnreadCount]
        CHECK ([UnreadCount] >= 0),
    CONSTRAINT [CK_InboxThread_MessageCount]
        CHECK ([MessageCount] >= 0),
    CONSTRAINT [CK_InboxThread_CollapsedCount]
        CHECK ([CollapsedCount] >= 0)
);
GO

CREATE NONCLUSTERED INDEX [IX_InboxThread_OwnerUser_Status_LastMessageAt]
    ON [${flyway:defaultSchema}].[InboxThread] ([OwnerUserID], [Status], [LastMessageAt] DESC)
    WHERE [DeletionState] = N'Active';
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Principal-scoped unified conversation thread spanning mail, calendar, chat, collaboration spaces, and OpenApp channels. Tagged natively via MJ: Tags and MJ: Tagged Items.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Immutable provider-assigned thread or conversation identifier scoped to AccountID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'ProviderThreadID';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Display subject or channel conversation title.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'Subject';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Short plain-text preview snippet of the latest message in the thread.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'Snippet';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp with offset of the most recent message in this thread, driving stream sort order.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'LastMessageAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Number of unread messages currently in this thread for the owner.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'UnreadCount';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Total number of messages hydrated or indexed in this thread.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'MessageCount';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether all rendered messages in the thread are marked read.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'IsRead';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether the thread has been archived out of the primary Inbox view.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'IsArchived';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether the user starred/flagged this thread for quick recall.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'IsStarred';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether deterministic rules or optional triage flagged this thread as awaiting a reply.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'NeedsReply';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional timestamp until which a snoozed thread remains hidden from the active Inbox view.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'SnoozedUntil';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether one or more participants are external to the organization, activating the External-Audience Guardrail.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'IsExternalAudience';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of external participant descriptors (name, email, organization) rendered in the External-Audience banner.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'ExternalParticipantsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Count of low-noise messages folded under deterministic busy-chat restraint.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'CollapsedCount';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional priority classification produced by triage: Urgent, High, Normal, or Low.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'TriagePriority';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional concise summary of busy threads produced by the swappable MJ: AI Prompts triage pass.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'TriageSummary';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Highest record-attachment governance state on this thread: None, Private Link, or Shared Snapshot.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'PromotionState';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Double-confirmed source deletion lifecycle state: Active, Hidden Pending Confirm, or Purged.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'DeletionState';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp of the first witnessed provider-not-found probe before the 24h second-confirmation purge window.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'FirstConfirmAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'When set to 1, supersedes all TTL eviction, deletion sweeps, and disconnect purge paths.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'LegalHold';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Operational mailbox bucket for this thread: Open, Archived, Snoozed, or Trash.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxThread',
    @level2type = N'COLUMN', @level2name = N'Status';
GO

-- -----------------------------------------------------------------------------
-- 5. InboxMessage (MJ: Inbox Messages)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxMessage] (
    [ID]                     UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxMessage_ID] DEFAULT (NEWSEQUENTIALID()),
    [ThreadID]               UNIQUEIDENTIFIER NOT NULL,
    [AccountID]              UNIQUEIDENTIFIER NOT NULL,
    [OwnerUserID]            UNIQUEIDENTIFIER NOT NULL,
    [ProviderMessageID]      NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Direction]              NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxMessage_Direction] DEFAULT (N'Inbound'),
    [MessageKind]            NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxMessage_MessageKind] DEFAULT (N'Original'),
    [AuthoredBy]             NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxMessage_AuthoredBy] DEFAULT (N'External Sender'),
    [SourceChannelKind]      NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxMessage_SourceChannelKind] DEFAULT (N'Email'),
    [SenderName]             NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SenderAddress]          NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RecipientsJSON]         NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Subject]                NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [BodyPlainText]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [BodyHTML]               NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [CanonicalDigest]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AttachmentsJSON]        NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SentAt]                 DATETIMEOFFSET NULL,
    [ReceivedAt]             DATETIMEOFFSET NULL,
    [IsRead]                 BIT NOT NULL
        CONSTRAINT [DF_InboxMessage_IsRead] DEFAULT (0),
    [IsDraft]                BIT NOT NULL
        CONSTRAINT [DF_InboxMessage_IsDraft] DEFAULT (0),
    [OutboxState]            NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxMessage_OutboxState] DEFAULT (N'None'),
    [OutboxSendsAt]          DATETIMEOFFSET NULL,
    [AudienceHash]           NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ExternalAcknowledged]   BIT NOT NULL
        CONSTRAINT [DF_InboxMessage_ExternalAcknowledged] DEFAULT (0),
    [InitiatedByAgentRunID]  UNIQUEIDENTIFIER NULL,
    [ActionExecutionLogID]   UNIQUEIDENTIFIER NULL,
    [ApprovalRequestID]      UNIQUEIDENTIFIER NULL,
    [GovernanceDecisionJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [MetadataJSON]           NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_InboxMessage] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxMessage_Account_ProviderMessage] UNIQUE ([AccountID], [ProviderMessageID]),
    CONSTRAINT [FK_InboxMessage_Thread]
        FOREIGN KEY ([ThreadID]) REFERENCES [${flyway:defaultSchema}].[InboxThread]([ID]),
    CONSTRAINT [FK_InboxMessage_Account]
        FOREIGN KEY ([AccountID]) REFERENCES [${flyway:defaultSchema}].[InboxAccount]([ID]),
    CONSTRAINT [FK_InboxMessage_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxMessage_InitiatedByAgentRun]
        FOREIGN KEY ([InitiatedByAgentRunID]) REFERENCES [${flyway:defaultSchema}].[AIAgentRun]([ID]),
    CONSTRAINT [FK_InboxMessage_ActionExecutionLog]
        FOREIGN KEY ([ActionExecutionLogID]) REFERENCES [${flyway:defaultSchema}].[ActionExecutionLog]([ID]),
    CONSTRAINT [FK_InboxMessage_ApprovalRequest]
        FOREIGN KEY ([ApprovalRequestID]) REFERENCES [${flyway:defaultSchema}].[AIAgentRequest]([ID]),
    CONSTRAINT [CK_InboxMessage_Direction]
        CHECK ([Direction] IN (N'Inbound', N'Outbound')),
    CONSTRAINT [CK_InboxMessage_MessageKind]
        CHECK ([MessageKind] IN (N'Original', N'Reply', N'Reply All', N'Forward', N'Draft')),
    CONSTRAINT [CK_InboxMessage_AuthoredBy]
        CHECK ([AuthoredBy] IN (N'Human', N'Agent Draft Unedited', N'Agent Draft Edited', N'Agent Auto Send', N'External Sender')),
    CONSTRAINT [CK_InboxMessage_SourceChannelKind]
        CHECK ([SourceChannelKind] IN (N'Email', N'Calendar', N'Slack', N'Teams', N'Collaboration', N'Shared Mailbox', N'Community', N'Portal', N'Ticket', N'Other')),
    CONSTRAINT [CK_InboxMessage_OutboxState]
        CHECK ([OutboxState] IN (N'None', N'Queued Undo', N'Sent', N'Cancelled', N'Pending Approval'))
);
GO

CREATE NONCLUSTERED INDEX [IX_InboxMessage_ThreadID_ReceivedAt]
    ON [${flyway:defaultSchema}].[InboxMessage] ([ThreadID], [ReceivedAt] ASC);
GO

CREATE NONCLUSTERED INDEX [IX_InboxMessage_OutboxState_SendsAt]
    ON [${flyway:defaultSchema}].[InboxMessage] ([OutboxState], [OutboxSendsAt] ASC)
    WHERE [OutboxState] = N'Queued Undo';
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Individual message, draft, or queued outbound reply inside an InboxThread, including keyed HMAC anchor digest, 10s Server Undo Outbox tracking, External-Audience hash, and agent governance audit trail.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Immutable provider message identifier (e.g., Graph ImmutableId, Gmail message ID, Slack ts, or local fixture ID) scoped to AccountID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'ProviderMessageID';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Message traffic direction: Inbound or Outbound.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'Direction';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Composition kind: Original (new compose), Reply, Reply All, Forward, or Draft.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'MessageKind';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Authorship provenance for governance & DLP enforcement: Human, Agent Draft Unedited, Agent Draft Edited, Agent Auto Send, or External Sender.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'AuthoredBy';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Normalized source modality: Email, Calendar, Slack, Teams, Collaboration, Shared Mailbox, Community, Portal, Ticket, or Other.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SourceChannelKind';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Display name of the message sender.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SenderName';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Email address, handle, or channel address of the message sender.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SenderAddress';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON object containing To, CC, and BCC recipient arrays with name, address, and external classification.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'RecipientsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Message-level subject line.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'Subject';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical plain-text body used for deterministic T0 entity anchoring, search, and pre-flight scanning.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'BodyPlainText';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Sanitized HTML body rendered inside a strict sandboxed container.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'BodyHTML';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Keyed HMAC-SHA-256 digest of BodyPlainText used to verify TextQuoteAnchor integrity and trigger re-anchoring on edited messages.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'CanonicalDigest';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of attachment metadata (opaque AttachmentKey, filename, MIME type, byte size, AV scan status).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'AttachmentsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp with offset when the message was sent by its author.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'SentAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp with offset when the message was received or ingested.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'ReceivedAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Per-message read flag synchronized according to the channel provider ReadState capability.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'IsRead';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this record represents an unsent draft (human-authored or AI-drafted).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'IsDraft';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Server Undo Outbox & approval pipeline state: None, Queued Undo, Sent, Cancelled, or Pending Approval.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'OutboxState';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Scheduled dispatch timestamp after the configurable Server Undo Outbox grace window elapses.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'OutboxSendsAt';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Server-computed HMAC over the normalized recipient set verified at send time to defeat TOCTOU external-recipient changes.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'AudienceHash';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether the human sender explicitly acknowledged the External-Audience Guardrail prior to queueing outbound delivery.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'ExternalAcknowledged';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Immutable JSON snapshot of the resolved 3-tier monotonic governance policy decision recorded at draft/send time.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'GovernanceDecisionJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Provider-specific structured metadata JSON (e.g., calendar start/end/RSVP, Slack channel/ts, Teams chat ID, quoted history snippet).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxMessage',
    @level2type = N'COLUMN', @level2name = N'MetadataJSON';
GO

-- -----------------------------------------------------------------------------
-- 6. InboxEntityResolver (MJ: Inbox Entity Resolvers) — Axis 2 Plugin Registry
--    Classic MJ Type Table + DriverClass registry for BaseInboxEntityResolver
--    (e.g., DeterministicT0 built-in $0 resolver, optional BizApps/AI resolvers).
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxEntityResolver] (
    [ID]                UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxEntityResolver_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]              NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]       NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DriverClass]       NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Priority]          INT NOT NULL
        CONSTRAINT [DF_InboxEntityResolver_Priority] DEFAULT (100),
    [IsEnabled]         BIT NOT NULL
        CONSTRAINT [DF_InboxEntityResolver_IsEnabled] DEFAULT (1),
    [ConfigurationJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_InboxEntityResolver] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxEntityResolver_Name] UNIQUE ([Name]),
    CONSTRAINT [UQ_InboxEntityResolver_DriverClass] UNIQUE ([DriverClass])
);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Metadata type table registering pluggable Inbox entity-linking resolvers resolved via ClassFactory(BaseInboxEntityResolver, DriverClass), executing strictly under principal RLS/FLS.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical unique name of the entity resolver (e.g., Deterministic T0 Resolver).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Summary of matching strategy, entity scope, and cost characteristics for this resolver.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'ClassFactory registration key implementing BaseInboxEntityResolver via @RegisterClass.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'DriverClass';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Execution priority order across active resolvers (lower numbers run first).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'Priority';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this entity resolver is enabled for message hydration and self-linking passes.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'IsEnabled';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional JSON configuration controlling candidate entity sets, code regex patterns, or confidence thresholds.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityResolver',
    @level2type = N'COLUMN', @level2name = N'ConfigurationJSON';
GO

-- -----------------------------------------------------------------------------
-- 7. InboxPromotionSink (MJ: Inbox Promotion Sinks) — Axis 3 Plugin Registry
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxPromotionSink] (
    [ID]                 UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxPromotionSink_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]               NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DisplayName]        NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]        NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DriverClass]        NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [TargetEntitiesJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SupportsRedaction]  BIT NOT NULL
        CONSTRAINT [DF_InboxPromotionSink_SupportsRedaction] DEFAULT (1),
    [SupportsWORM]       BIT NOT NULL
        CONSTRAINT [DF_InboxPromotionSink_SupportsWORM] DEFAULT (0),
    [IsActive]           BIT NOT NULL
        CONSTRAINT [DF_InboxPromotionSink_IsActive] DEFAULT (1),
    CONSTRAINT [PK_InboxPromotionSink] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxPromotionSink_Name] UNIQUE ([Name]),
    CONSTRAINT [UQ_InboxPromotionSink_DriverClass] UNIQUE ([DriverClass])
);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Metadata registry of pluggable Attach-to-Record promotion sinks resolved via ClassFactory(BaseInboxPromotionSink, DriverClass).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical unique name of the promotion sink.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-facing label rendered in the Attach-to-Record sink selector.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'DisplayName';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Description of where and how promoted immutable snapshots are persisted by this sink.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'ClassFactory registration key implementing BaseInboxPromotionSink via @RegisterClass.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'DriverClass';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional JSON allowlist of target entity names supported by this sink (NULL allows any readable entity).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'TargetEntitiesJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this sink supports click-to-redact TextQuoteAnchor redactions on promoted snapshots.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'SupportsRedaction';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this sink enforces write-once-read-many archival retention semantics.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'SupportsWORM';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this promotion sink is active and selectable during Attach-to-Record flows.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxPromotionSink',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 8. InboxEntityLink (MJ: Inbox Entity Links)
--    Principal-bound inline T0 entity self-links, owner-only Private Link
--    attachments, and team-visible redacted Shared Snapshot promotions.
--    References InboxEntityResolver via ResolverID (zero raw DriverClass string).
--    Polymorphic FK: TargetRecordID -> TargetEntityID (declared in metadata).
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxEntityLink] (
    [ID]                    UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxEntityLink_ID] DEFAULT (NEWSEQUENTIALID()),
    [ThreadID]              UNIQUEIDENTIFIER NOT NULL,
    [MessageID]             UNIQUEIDENTIFIER NULL,
    [ResolvedForUserID]     UNIQUEIDENTIFIER NOT NULL,
    [TargetEntityID]        UNIQUEIDENTIFIER NOT NULL,
    [TargetRecordID]        NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [TargetDisplayName]     NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LinkKind]              NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxEntityLink_LinkKind] DEFAULT (N'Inline T0'),
    [ResolverID]            UNIQUEIDENTIFIER NOT NULL,
    [TextQuoteAnchorJSON]   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Confidence]            DECIMAL(5, 4) NOT NULL
        CONSTRAINT [DF_InboxEntityLink_Confidence] DEFAULT (1.0000),
    [State]                 NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxEntityLink_State] DEFAULT (N'Active'),
    [PromotionSinkID]       UNIQUEIDENTIFIER NULL,
    [SinkRecordID]          NVARCHAR(450) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RedactedSnapshotText]  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RedactionsJSON]        NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PreflightWarningsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PromotedAt]            DATETIMEOFFSET NULL,
    CONSTRAINT [PK_InboxEntityLink] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_InboxEntityLink_Thread]
        FOREIGN KEY ([ThreadID]) REFERENCES [${flyway:defaultSchema}].[InboxThread]([ID]),
    CONSTRAINT [FK_InboxEntityLink_Message]
        FOREIGN KEY ([MessageID]) REFERENCES [${flyway:defaultSchema}].[InboxMessage]([ID]),
    CONSTRAINT [FK_InboxEntityLink_ResolvedForUser]
        FOREIGN KEY ([ResolvedForUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxEntityLink_TargetEntity]
        FOREIGN KEY ([TargetEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_InboxEntityLink_Resolver]
        FOREIGN KEY ([ResolverID]) REFERENCES [${flyway:defaultSchema}].[InboxEntityResolver]([ID]),
    CONSTRAINT [FK_InboxEntityLink_PromotionSink]
        FOREIGN KEY ([PromotionSinkID]) REFERENCES [${flyway:defaultSchema}].[InboxPromotionSink]([ID]),
    CONSTRAINT [CK_InboxEntityLink_LinkKind]
        CHECK ([LinkKind] IN (N'Inline T0', N'Private Link', N'Shared Snapshot')),
    CONSTRAINT [CK_InboxEntityLink_State]
        CHECK ([State] IN (N'Active', N'Confirmed', N'Dismissed', N'Corrected', N'Retracted')),
    CONSTRAINT [CK_InboxEntityLink_Confidence]
        CHECK ([Confidence] >= 0.0000 AND [Confidence] <= 1.0000)
);
GO

CREATE NONCLUSTERED INDEX [IX_InboxEntityLink_TargetEntity_Record_Kind]
    ON [${flyway:defaultSchema}].[InboxEntityLink] ([TargetEntityID], [TargetRecordID], [LinkKind]);
GO

CREATE NONCLUSTERED INDEX [IX_InboxEntityLink_Thread_ResolvedForUser]
    ON [${flyway:defaultSchema}].[InboxEntityLink] ([ThreadID], [ResolvedForUserID]);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Principal-bound inline T0 entity self-links, owner-only Private Link bindings, and team-visible click-to-redact Shared Snapshot promotions connecting Inbox threads to MJ business records.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Polymorphic target business record primary key paired with TargetEntityID (EntityIDFieldName declared in metadata).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'TargetRecordID';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Cached display label of the linked target record; always re-verified under live RLS/FLS prior to rendering.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'TargetDisplayName';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Visibility and binding tier: Inline T0 (owner overlay), Private Link (owner-only record pointer), or Shared Snapshot (immutable team record).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'LinkKind';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'W3C TextQuoteAnchor JSON (Exact, Prefix, Suffix, and keyed HMAC-SHA-256 CanonicalDigest) surviving message edits via Reanchor().',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'TextQuoteAnchorJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Normalized match confidence between 0.0000 and 1.0000.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'Confidence';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Link lifecycle and user feedback state: Active, Confirmed, Dismissed, Corrected, or Retracted.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'State';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Record identifier returned by the target BaseInboxPromotionSink upon Shared Snapshot persistence.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'SinkRecordID';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Immutable post-redaction snapshot body written for Shared Snapshot promotions (with owner inline links stripped).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'RedactedSnapshotText';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of applied click-to-redact TextQuoteAnchor spans and replacement labels.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'RedactionsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of Pre-Flight governance scan findings (Blocking/Warning) and human acknowledgments recorded at promotion time.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'PreflightWarningsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Timestamp with offset when this link was promoted to a Shared Snapshot.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxEntityLink',
    @level2type = N'COLUMN', @level2name = N'PromotedAt';
GO

-- -----------------------------------------------------------------------------
-- 9. InboxRule (MJ: Inbox Rules)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxRule] (
    [ID]             UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxRule_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]    UNIQUEIDENTIFIER NULL,
    [Scope]          NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxRule_Scope] DEFAULT (N'User'),
    [Name]           NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]    NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Priority]       INT NOT NULL
        CONSTRAINT [DF_InboxRule_Priority] DEFAULT (100),
    [ConditionsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ActionsJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [IsActive]       BIT NOT NULL
        CONSTRAINT [DF_InboxRule_IsActive] DEFAULT (1),
    CONSTRAINT [PK_InboxRule] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_InboxRule_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_InboxRule_Scope]
        CHECK ([Scope] IN (N'User', N'Org Default', N'Org Lock')),
    CONSTRAINT [CK_InboxRule_OwnerRequiredForUserScope]
        CHECK ([Scope] <> N'User' OR [OwnerUserID] IS NOT NULL)
);
GO

CREATE NONCLUSTERED INDEX [IX_InboxRule_Scope_Owner_Priority]
    ON [${flyway:defaultSchema}].[InboxRule] ([Scope], [OwnerUserID], [Priority] ASC)
    WHERE [IsActive] = 1;
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Deterministic zero-AI inbox automation rules (filter -> categorize, tag via MJ: Tagged Items, prioritize, collapse, snooze, archive, or auto-link) evaluated in priority order.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Rule governance scope: User (personal), Org Default (overridable), or Org Lock (non-overridable).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'Scope';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-readable rule title displayed in the Deterministic Inbox Rules panel.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional explanation of the rule purpose and trigger criteria.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Deterministic evaluation order (lower numbers execute first).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'Priority';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Structured JSON predicate specification matching sender domain, channel type, subject, headers, or mention flags.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'ConditionsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Structured JSON action list applied deterministically when ConditionsJSON matches.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'ActionsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this deterministic rule is currently active.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxRule',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 10. InboxAgentExtension (MJ: Inbox Agent Extensions) — Axis 4 Plugin Registry
--     Strictly ABOVE the primitive. Default IsEnabled = 0 (0px AI chrome at rest).
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxAgentExtension] (
    [ID]                   UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxAgentExtension_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]                 NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DisplayName]          NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DriverClass]          NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [AIAgentID]            UNIQUEIDENTIFIER NULL,
    [UISlotsJSON]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SubscribedEventsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [RequiredScopesJSON]   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Priority]             INT NOT NULL
        CONSTRAINT [DF_InboxAgentExtension_Priority] DEFAULT (100),
    [IsEnabled]            BIT NOT NULL
        CONSTRAINT [DF_InboxAgentExtension_IsEnabled] DEFAULT (0),
    CONSTRAINT [PK_InboxAgentExtension] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_InboxAgentExtension_Name] UNIQUE ([Name]),
    CONSTRAINT [UQ_InboxAgentExtension_DriverClass] UNIQUE ([DriverClass]),
    CONSTRAINT [FK_InboxAgentExtension_AIAgent]
        FOREIGN KEY ([AIAgentID]) REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID])
);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Opt-in registry of agent extensions attaching strictly above the Unified Inbox primitive via UI Contribution Slots, Principal-Scoped Tools, and Event Hooks (default disabled -> 0px AI chrome).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical unique name of the inbox agent extension.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-facing extension title shown in the opt-in Agent Extensions menu.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'DisplayName';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Description of what this agent extension contributes when explicitly enabled.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'ClassFactory registration key implementing BaseInboxAgentExtension via @RegisterClass.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'DriverClass';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of UI Contribution Slots targeted by this extension (TopBannerSlot, InlineThreadSlot, RightRailSlot).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'UISlotsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of typed Inbox lifecycle events subscribed by this extension.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'SubscribedEventsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'JSON array of principal-scoped permission scopes requested by this extension (never permits bypassing server monotonic governance).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'RequiredScopesJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Slot rendering and event dispatch priority order (lower executes first).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'Priority';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Opt-in enable switch (defaults to 0 so Pure Primitive renders 0px AI chrome when unused).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAgentExtension',
    @level2type = N'COLUMN', @level2name = N'IsEnabled';
GO

-- -----------------------------------------------------------------------------
-- 11. InboxGovernancePolicy (MJ: Inbox Governance Policies)
--     3-Tier Monotonic Governance & Inbox Configuration:
--       Tier 1: Organization -> Tier 2: Department / Role -> Tier 3: User
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]                       NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]                NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ScopeLevel]                 NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_ScopeLevel] DEFAULT (N'Organization'),
    [RoleID]                     UNIQUEIDENTIFIER NULL,
    [UserID]                     UNIQUEIDENTIFIER NULL,
    [DepartmentKey]              NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Priority]                   INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_Priority] DEFAULT (100),
    [AllowExternalAutoSend]      BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_AllowExternalAutoSend] DEFAULT (0),
    [AllowInternalAutoSend]      BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_AllowInternalAutoSend] DEFAULT (0),
    [AllowAgentDrafting]         BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_AllowAgentDrafting] DEFAULT (1),
    [RequireApprovalForExternal] BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_RequireApprovalForExternal] DEFAULT (1),
    [MaxAutoSendsPerHour]        INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_MaxAutoSendsPerHour] DEFAULT (0),
    [UndoWindowSeconds]          INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_UndoWindowSeconds] DEFAULT (10),
    [ReadDwellMs]                INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_ReadDwellMs] DEFAULT (1500),
    [BusyChatCollapseThreshold]  INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_BusyChatCollapseThreshold] DEFAULT (5),
    [BodyRetentionDays]          INT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_BodyRetentionDays] DEFAULT (90),
    [AllowedChannelTypeIDsJSON]  NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EnableAITriage]             BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_EnableAITriage] DEFAULT (0),
    [DefaultTriagePromptID]      UNIQUEIDENTIFIER NULL,
    [DefaultDraftPromptID]       UNIQUEIDENTIFIER NULL,
    [DefaultEntityLinkPromptID]  UNIQUEIDENTIFIER NULL,
    [ConfigJSON]                 NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                   BIT NOT NULL
        CONSTRAINT [DF_InboxGovernancePolicy_IsActive] DEFAULT (1),
    CONSTRAINT [PK_InboxGovernancePolicy] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_InboxGovernancePolicy_Role]
        FOREIGN KEY ([RoleID]) REFERENCES [${flyway:defaultSchema}].[Role]([ID]),
    CONSTRAINT [FK_InboxGovernancePolicy_User]
        FOREIGN KEY ([UserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_InboxGovernancePolicy_DefaultTriagePrompt]
        FOREIGN KEY ([DefaultTriagePromptID]) REFERENCES [${flyway:defaultSchema}].[AIPrompt]([ID]),
    CONSTRAINT [FK_InboxGovernancePolicy_DefaultDraftPrompt]
        FOREIGN KEY ([DefaultDraftPromptID]) REFERENCES [${flyway:defaultSchema}].[AIPrompt]([ID]),
    CONSTRAINT [FK_InboxGovernancePolicy_DefaultEntityLinkPrompt]
        FOREIGN KEY ([DefaultEntityLinkPromptID]) REFERENCES [${flyway:defaultSchema}].[AIPrompt]([ID]),
    CONSTRAINT [CK_InboxGovernancePolicy_ScopeLevel]
        CHECK ([ScopeLevel] IN (N'Organization', N'Department', N'Role', N'User')),
    CONSTRAINT [CK_InboxGovernancePolicy_ScopeTarget]
        CHECK (
            ([ScopeLevel] = N'Organization' AND [RoleID] IS NULL AND [UserID] IS NULL AND [DepartmentKey] IS NULL)
            OR ([ScopeLevel] = N'Department' AND [DepartmentKey] IS NOT NULL AND [RoleID] IS NULL AND [UserID] IS NULL)
            OR ([ScopeLevel] = N'Role' AND [RoleID] IS NOT NULL AND [UserID] IS NULL AND [DepartmentKey] IS NULL)
            OR ([ScopeLevel] = N'User' AND [UserID] IS NOT NULL AND [RoleID] IS NULL AND [DepartmentKey] IS NULL)
        ),
    CONSTRAINT [CK_InboxGovernancePolicy_MaxAutoSendsPerHour]
        CHECK ([MaxAutoSendsPerHour] >= 0),
    CONSTRAINT [CK_InboxGovernancePolicy_UndoWindowSeconds]
        CHECK ([UndoWindowSeconds] >= 0 AND [UndoWindowSeconds] <= 300),
    CONSTRAINT [CK_InboxGovernancePolicy_ReadDwellMs]
        CHECK ([ReadDwellMs] >= 0),
    CONSTRAINT [CK_InboxGovernancePolicy_BusyChatCollapseThreshold]
        CHECK ([BusyChatCollapseThreshold] >= 1),
    CONSTRAINT [CK_InboxGovernancePolicy_BodyRetentionDays]
        CHECK ([BodyRetentionDays] >= 0)
);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxGovernancePolicy_ActiveOrg]
    ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([ScopeLevel])
    WHERE [ScopeLevel] = N'Organization' AND [IsActive] = 1;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_InboxGovernancePolicy_ActiveUser]
    ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([UserID])
    WHERE [ScopeLevel] = N'User' AND [UserID] IS NOT NULL AND [IsActive] = 1;
GO

CREATE NONCLUSTERED INDEX [IX_InboxGovernancePolicy_Scope_Active]
    ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([ScopeLevel], [IsActive], [Priority] ASC);
GO

EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'3-tier monotonic governance policy and Inbox configuration (Organization -> Department/Role -> User). Lower tiers may tighten restrictions or pick preferences within upper ceilings, never weaken upper-tier prohibitions.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Human-readable policy name (e.g., Organization Default Policy, Sales Department Policy, User Override).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Administrative summary of the governance rules and intent captured by this policy tier.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Monotonic hierarchy tier: Organization (highest ceiling), Department, Role, or User (narrowest override).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'ScopeLevel';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Department identifier targeted when ScopeLevel is Department (NULL for other scope levels).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'DepartmentKey';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Tie-breaking priority among peer policies within the same tier (lower executes first; monotonic intersection takes the strictest bound across all matching tiers).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'Priority';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether autonomous agents may send messages to external recipients without prior approval (monotonic AND across tiers; defaults to 0).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'AllowExternalAutoSend';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether autonomous agents may send messages to internal recipients (monotonic AND across tiers; defaults to 0).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'AllowInternalAutoSend';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether agents and the composer Draft Reply button may generate editable reply drafts (monotonic AND across tiers).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'AllowAgentDrafting';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether external sends initiated by agents require an explicit human approval request before dispatch (monotonic OR across tiers; defaults to 1).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'RequireApprovalForExternal';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Hourly cap on agent-initiated sends per user (monotonic MIN across tiers; 0 disables autonomous sends).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'MaxAutoSendsPerHour';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Minimum Server Undo Outbox grace period in seconds before outbound delivery dispatches (monotonic MAX across tiers; defaults to 10s).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'UndoWindowSeconds';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Dwell duration in milliseconds before opening a thread triggers bidirectional mark-as-read (defaults to 1500ms).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'ReadDwellMs';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Minimum unmentioned chat messages per hour in a room before busy-chat collapse activates (defaults to 5).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'BusyChatCollapseThreshold';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Maximum encrypted body cache retention days (monotonic MIN across tiers; defaults to 90 days).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'BodyRetentionDays';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional JSON array of InboxChannelType IDs permitted by this policy tier (monotonic set intersection across tiers; NULL = unrestricted at this tier).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'AllowedChannelTypeIDsJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether the fast swappable MJ: AI Prompts triage pass runs after message hydration (0 = pure $0 deterministic mode; monotonic AND if Org disables AI triage).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'EnableAITriage';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Additional extensible policy configuration JSON (e.g., internal domain list, custom DLP patterns, quiet hours).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'ConfigJSON';
EXEC sys.sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this governance policy record is active during effective policy resolution.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxGovernancePolicy',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO























































/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen against MJ_SWF_UnifiedInbox_20261224
 * for the 11 Unified Inbox v3 Core Primitive tables created above:
 *   - Entity inserts (with AllowCaching=0, TrackRecordChanges=0 on operational entities)
 *   - ApplicationEntity & EntityPermission inserts
 *   - EntityField inserts (apply-time MAX(Sequence)+1; base columns before virtual)
 *   - EntityFieldValue & ValueListType sync from CHECK constraints
 *   - EntityUniqueKey, EntityIndex, and FK index definitions
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL & generated base views
 *   - spCreate / spUpdate / spDelete CRUD stored procedures and role grants
 *
 * Do NOT edit below by hand. If the hand-written DDL above changes, re-run CodeGen
 * and replace this entire generated section.
 * ===================================================================================== */

/* SQL generated to create new entity MJ: Inbox Messages */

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
         '70907986-0493-4df3-bb58-f475214fabe3',
         'MJ: Inbox Messages',
         'Inbox Messages',
         'Individual message, draft, or queued outbound reply inside an InboxThread, including keyed HMAC anchor digest, 10s Server Undo Outbox tracking, External-Audience hash, and agent governance audit trail.',
         NULL,
         'InboxMessage',
         'vwInboxMessages',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Messages to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '70907986-0493-4df3-bb58-f475214fabe3', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Messages for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Messages for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Messages for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Entity Resolvers */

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
         '4fef4c30-ee53-4e32-80dc-286d9c07e75a',
         'MJ: Inbox Entity Resolvers',
         'Inbox Entity Resolvers',
         'Metadata type table registering pluggable Inbox entity-linking resolvers resolved via ClassFactory(BaseInboxEntityResolver, DriverClass), executing strictly under principal RLS/FLS.',
         NULL,
         'InboxEntityResolver',
         'vwInboxEntityResolvers',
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


/* SQL generated to add entity MJ: Inbox Entity Resolvers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '4fef4c30-ee53-4e32-80dc-286d9c07e75a', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Promotion Sinks */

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
         '2971f8e0-adbd-4037-aa1f-4dbd7b89f70d',
         'MJ: Inbox Promotion Sinks',
         'Inbox Promotion Sinks',
         'Metadata registry of pluggable Attach-to-Record promotion sinks resolved via ClassFactory(BaseInboxPromotionSink, DriverClass).',
         NULL,
         'InboxPromotionSink',
         'vwInboxPromotionSinks',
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


/* SQL generated to add entity MJ: Inbox Promotion Sinks to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '2971f8e0-adbd-4037-aa1f-4dbd7b89f70d', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Entity Links */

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
         'fc27a550-5abc-44dd-a4d8-681547ec45e8',
         'MJ: Inbox Entity Links',
         'Inbox Entity Links',
         'Principal-bound inline T0 entity self-links, owner-only Private Link bindings, and team-visible click-to-redact Shared Snapshot promotions connecting Inbox threads to MJ business records.',
         NULL,
         'InboxEntityLink',
         'vwInboxEntityLinks',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Entity Links to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'fc27a550-5abc-44dd-a4d8-681547ec45e8', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Entity Links for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Entity Links for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Entity Links for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Rules */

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
         'b4838040-5c2f-4d48-b4b9-d3af08ef6f47',
         'MJ: Inbox Rules',
         'Inbox Rules',
         'Deterministic zero-AI inbox automation rules (filter -> categorize, tag via MJ: Tagged Items, prioritize, collapse, snooze, archive, or auto-link) evaluated in priority order.',
         NULL,
         'InboxRule',
         'vwInboxRules',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Rules to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'b4838040-5c2f-4d48-b4b9-d3af08ef6f47', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Rules for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Rules for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Rules for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Agent Extensions */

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
         '41135d66-6af2-4fd1-8561-90ce5e37eb5c',
         'MJ: Inbox Agent Extensions',
         'Inbox Agent Extensions',
         'Opt-in registry of agent extensions attaching strictly above the Unified Inbox primitive via UI Contribution Slots, Principal-Scoped Tools, and Event Hooks (default disabled -> 0px AI chrome).',
         NULL,
         'InboxAgentExtension',
         'vwInboxAgentExtensions',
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


/* SQL generated to add entity MJ: Inbox Agent Extensions to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '41135d66-6af2-4fd1-8561-90ce5e37eb5c', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Governance Policies */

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
         '00047fdd-0029-4ffa-8f7b-f17aff34355e',
         'MJ: Inbox Governance Policies',
         'Inbox Governance Policies',
         '3-tier monotonic governance policy and Inbox configuration (Organization -> Department/Role -> User). Lower tiers may tighten restrictions or pick preferences within upper ceilings, never weaken upper-tier prohibitions.',
         NULL,
         'InboxGovernancePolicy',
         'vwInboxGovernancePolicies',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Governance Policies to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '00047fdd-0029-4ffa-8f7b-f17aff34355e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Channel Types */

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
         '6f39480f-4906-4558-941f-29f431b3ba3e',
         'MJ: Inbox Channel Types',
         'Inbox Channel Types',
         'Metadata type table registering first-party, OpenApp, and custom Unified Inbox channel provider plugins resolved via ClassFactory(BaseInboxChannelProvider, DriverClass).',
         NULL,
         'InboxChannelType',
         'vwInboxChannelTypes',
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


/* SQL generated to add entity MJ: Inbox Channel Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '6f39480f-4906-4558-941f-29f431b3ba3e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Channel Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Channel Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Channel Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Accounts */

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
         '732c52c9-e214-4011-9292-83c0bfbeb87d',
         'MJ: Inbox Accounts',
         'Inbox Accounts',
         'User-owned, org-shared, or native virtual channel accounts bound into the Unified Inbox sync spine. Ties directly to MJ: User Connected Accounts when using delegated OAuth; never stores raw OAuth tokens.',
         NULL,
         'InboxAccount',
         'vwInboxAccounts',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '732c52c9-e214-4011-9292-83c0bfbeb87d', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Accounts for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Accounts for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Accounts for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Categories */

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
         'a693997f-a5b9-4b0c-9b74-62fce91131cd',
         'MJ: Inbox Categories',
         'Inbox Categories',
         'Hierarchical metadata table of standard org/BizApp-shipped (OwnerUserID IS NULL) and user-custom (OwnerUserID IS NOT NULL) Inbox triage categories, injected dynamically into the swappable triage AI prompt.',
         NULL,
         'InboxCategory',
         'vwInboxCategories',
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


/* SQL generated to add entity MJ: Inbox Categories to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'a693997f-a5b9-4b0c-9b74-62fce91131cd', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Categories for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Categories for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Categories for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to create new entity MJ: Inbox Threads */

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
         '42acaeef-0dcc-4a2c-b974-388634ae3c5f',
         'MJ: Inbox Threads',
         'Inbox Threads',
         'Principal-scoped unified conversation thread spanning mail, calendar, chat, collaboration spaces, and OpenApp channels. Tagged natively via MJ: Tags and MJ: Tagged Items.',
         NULL,
         'InboxThread',
         'vwInboxThreads',
         '${flyway:defaultSchema}',
         1,
         1,
         0,
         0,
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


/* SQL generated to add entity MJ: Inbox Threads to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '42acaeef-0dcc-4a2c-b974-388634ae3c5f', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());


/* SQL generated to add permission for entity MJ: Inbox Threads for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Threads for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL generated to add permission for entity MJ: Inbox Threads for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
UPDATE [${flyway:defaultSchema}].[InboxEntityResolver] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ADD CONSTRAINT [DF___mj_InboxEntityResolver___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
UPDATE [${flyway:defaultSchema}].[InboxEntityResolver] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityResolver */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityResolver] ADD CONSTRAINT [DF___mj_InboxEntityResolver___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
UPDATE [${flyway:defaultSchema}].[InboxChannelType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ADD CONSTRAINT [DF___mj_InboxChannelType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
UPDATE [${flyway:defaultSchema}].[InboxChannelType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxChannelType */
ALTER TABLE [${flyway:defaultSchema}].[InboxChannelType] ADD CONSTRAINT [DF___mj_InboxChannelType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxThread */
UPDATE [${flyway:defaultSchema}].[InboxThread] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ADD CONSTRAINT [DF___mj_InboxThread___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxThread */
UPDATE [${flyway:defaultSchema}].[InboxThread] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxThread */
ALTER TABLE [${flyway:defaultSchema}].[InboxThread] ADD CONSTRAINT [DF___mj_InboxThread___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
UPDATE [${flyway:defaultSchema}].[InboxPromotionSink] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ADD CONSTRAINT [DF___mj_InboxPromotionSink___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
UPDATE [${flyway:defaultSchema}].[InboxPromotionSink] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxPromotionSink */
ALTER TABLE [${flyway:defaultSchema}].[InboxPromotionSink] ADD CONSTRAINT [DF___mj_InboxPromotionSink___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxCategory */
UPDATE [${flyway:defaultSchema}].[InboxCategory] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ADD CONSTRAINT [DF___mj_InboxCategory___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxCategory */
UPDATE [${flyway:defaultSchema}].[InboxCategory] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxCategory */
ALTER TABLE [${flyway:defaultSchema}].[InboxCategory] ADD CONSTRAINT [DF___mj_InboxCategory___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
UPDATE [${flyway:defaultSchema}].[InboxEntityLink] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ADD CONSTRAINT [DF___mj_InboxEntityLink___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
UPDATE [${flyway:defaultSchema}].[InboxEntityLink] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxEntityLink */
ALTER TABLE [${flyway:defaultSchema}].[InboxEntityLink] ADD CONSTRAINT [DF___mj_InboxEntityLink___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAccount */
UPDATE [${flyway:defaultSchema}].[InboxAccount] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ADD CONSTRAINT [DF___mj_InboxAccount___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAccount */
UPDATE [${flyway:defaultSchema}].[InboxAccount] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAccount */
ALTER TABLE [${flyway:defaultSchema}].[InboxAccount] ADD CONSTRAINT [DF___mj_InboxAccount___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
UPDATE [${flyway:defaultSchema}].[InboxAgentExtension] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ADD CONSTRAINT [DF___mj_InboxAgentExtension___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
UPDATE [${flyway:defaultSchema}].[InboxAgentExtension] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxAgentExtension */
ALTER TABLE [${flyway:defaultSchema}].[InboxAgentExtension] ADD CONSTRAINT [DF___mj_InboxAgentExtension___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxRule */
UPDATE [${flyway:defaultSchema}].[InboxRule] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ADD CONSTRAINT [DF___mj_InboxRule___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxRule */
UPDATE [${flyway:defaultSchema}].[InboxRule] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxRule */
ALTER TABLE [${flyway:defaultSchema}].[InboxRule] ADD CONSTRAINT [DF___mj_InboxRule___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
UPDATE [${flyway:defaultSchema}].[InboxGovernancePolicy] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ADD CONSTRAINT [DF___mj_InboxGovernancePolicy___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
UPDATE [${flyway:defaultSchema}].[InboxGovernancePolicy] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxGovernancePolicy */
ALTER TABLE [${flyway:defaultSchema}].[InboxGovernancePolicy] ADD CONSTRAINT [DF___mj_InboxGovernancePolicy___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxMessage */
UPDATE [${flyway:defaultSchema}].[InboxMessage] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ADD CONSTRAINT [DF___mj_InboxMessage___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxMessage */
UPDATE [${flyway:defaultSchema}].[InboxMessage] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.InboxMessage */
ALTER TABLE [${flyway:defaultSchema}].[InboxMessage] ADD CONSTRAINT [DF___mj_InboxMessage___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to insert 194 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22dd48a0-42cf-453a-ae20-2bdddf53bef9' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'ID')) BEGIN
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
            '22dd48a0-42cf-453a-ae20-2bdddf53bef9',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c8c18741-a91f-4e76-baf8-f2e39f1c7b74' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'Name')) BEGIN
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
            'c8c18741-a91f-4e76-baf8-f2e39f1c7b74',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'Name',
            'Name',
            'Canonical unique name of the entity resolver (e.g., Deterministic T0 Resolver).',
            'nvarchar',
            200,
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be23c932-8aae-44ac-8a38-e3156ac76a75' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'Description')) BEGIN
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
            'be23c932-8aae-44ac-8a38-e3156ac76a75',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'Description',
            'Description',
            'Summary of matching strategy, entity scope, and cost characteristics for this resolver.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e13b17f8-3a5f-43b8-bdd2-6ea69db488e2' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'DriverClass')) BEGIN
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
            'e13b17f8-3a5f-43b8-bdd2-6ea69db488e2',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'DriverClass',
            'Driver Class',
            'ClassFactory registration key implementing BaseInboxEntityResolver via @RegisterClass.',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df6133c9-f4f0-402d-a55f-b12f6fbc14ff' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'Priority')) BEGIN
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
            'df6133c9-f4f0-402d-a55f-b12f6fbc14ff',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'Priority',
            'Priority',
            'Execution priority order across active resolvers (lower numbers run first).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e7718240-c51f-4dce-917a-d6c68d13f358' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'IsEnabled')) BEGIN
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
            'e7718240-c51f-4dce-917a-d6c68d13f358',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'IsEnabled',
            'Is Enabled',
            'Whether this entity resolver is enabled for message hydration and self-linking passes.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd96d48e4-c9b5-4bf3-b93d-17029634c72d' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = 'ConfigurationJSON')) BEGIN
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
            'd96d48e4-c9b5-4bf3-b93d-17029634c72d',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
            'ConfigurationJSON',
            'Configuration JSON',
            'Optional JSON configuration controlling candidate entity sets, code regex patterns, or confidence thresholds.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e83a32c1-c1ed-4efa-9897-e1778c79aa27' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = '__mj_CreatedAt')) BEGIN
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
            'e83a32c1-c1ed-4efa-9897-e1778c79aa27',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb608e94-0481-47dd-aa49-bffa91edc63b' OR (EntityID = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'fb608e94-0481-47dd-aa49-bffa91edc63b',
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', -- Entity: MJ: Inbox Entity Resolvers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7f21f7e8-7ff8-4665-9c6e-94ca4ea8ab70' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'ID')) BEGIN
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
            '7f21f7e8-7ff8-4665-9c6e-94ca4ea8ab70',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4392e7e0-001d-42d4-b7f7-41abbbab996a' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'Name')) BEGIN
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
            '4392e7e0-001d-42d4-b7f7-41abbbab996a',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'Name',
            'Name',
            'Canonical unique name of the inbox channel type (e.g., Outlook, Teams Delegated Chat, MJ Collaboration, BizApps Community Forum).',
            'nvarchar',
            200,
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'da7ab9e2-309f-4e4f-bfc2-469a89703b12' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'DisplayName')) BEGIN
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
            'da7ab9e2-309f-4e4f-bfc2-469a89703b12',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'DisplayName',
            'Display Name',
            'Human-facing label rendered in the Inbox navigation rail and Connected Accounts registry.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1aa97f82-713f-4ff5-bd2a-8910a385b1ff' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'Description')) BEGIN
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
            '1aa97f82-713f-4ff5-bd2a-8910a385b1ff',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'Description',
            'Description',
            'Optional administrative description of this channel plugin and its operating characteristics.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cdf90acc-1993-407f-a98b-99bea35e43a0' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'DriverClass')) BEGIN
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
            'cdf90acc-1993-407f-a98b-99bea35e43a0',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'DriverClass',
            'Driver Class',
            'ClassFactory registration key implementing BaseInboxChannelProvider via @RegisterClass.',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c34bb1ce-88c5-412e-92cd-a10745aa429c' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'Category')) BEGIN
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
            'c34bb1ce-88c5-412e-92cd-a10745aa429c',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'Category',
            'Category',
            'Origin category of the channel plugin: First Party, Open App, or Custom.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'First Party',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '426ac88b-c51a-40df-b815-fea2521db0be' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'AuthMode')) BEGIN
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
            '426ac88b-c51a-40df-b815-fea2521db0be',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'AuthMode',
            'Auth Mode',
            'Authentication model required by this channel: OAuth Delegated, OAuth Org Scoped, Native MJ Auth, Socket App Token, Local Fixture, or Custom.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'OAuth Delegated',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f32c5fdc-0c7d-4c45-85d5-77e5d7663c5e' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'UserConnectedAccountTypeID')) BEGIN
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
            'f32c5fdc-0c7d-4c45-85d5-77e5d7663c5e',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'UserConnectedAccountTypeID',
            'User Connected Account Type ID',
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
            'D549132E-82B8-4062-96F3-50064713610A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5d1a4226-3300-4364-8249-c7b79da57364' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'CapabilitiesJSON')) BEGIN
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
            '5d1a4226-3300-4364-8249-c7b79da57364',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'CapabilitiesJSON',
            'Capabilities JSON',
            'JSON capability contract declaring channel shape, read-state granularity, push transport, cache policy, deletion semantics, and external audience awareness.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd493b8d7-f9e6-4086-acd4-4db440abaf37' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'Icon')) BEGIN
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
            'd493b8d7-f9e6-4086-acd4-4db440abaf37',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'Icon',
            'Icon',
            'FontAwesome icon class or semantic channel icon identifier displayed in Inbox surfaces.',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '04cb33a4-2ff4-4d52-9f73-749946eeb5d5' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'BrandToken')) BEGIN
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
            '04cb33a4-2ff4-4d52-9f73-749946eeb5d5',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'BrandToken',
            'Brand Token',
            'CSS semantic design token name (e.g., --mj-inbox-channel-outlook) for tasteful channel micro-accenting.',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fbda57e3-4458-4025-8606-9c479ee9a8ee' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'DefaultRetentionDays')) BEGIN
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
            'fbda57e3-4458-4025-8606-9c479ee9a8ee',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'DefaultRetentionDays',
            'Default Retention Days',
            'Default encrypted body cache retention window in days (0 for native no-cache MJ channels).',
            'int',
            4,
            10,
            0,
            0,
            '(90)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f8df2c69-40d4-4e57-ba1b-3fd06502c965' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'MaxCacheDays')) BEGIN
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
            'f8df2c69-40d4-4e57-ba1b-3fd06502c965',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'MaxCacheDays',
            'Max Cache Days',
            'Hard ceiling on body cache retention in days enforced by provider policy or terms of service.',
            'int',
            4,
            10,
            0,
            0,
            '(180)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '55f1ddcb-c71c-4d44-8fa6-26dac128f798' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'ProviderDocsURL')) BEGIN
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
            '55f1ddcb-c71c-4d44-8fa6-26dac128f798',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'ProviderDocsURL',
            'Provider Docs URL',
            'Documentation URL for configuring or extending this channel provider.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9f8a22cf-eb42-4f3a-a4bb-76eeca59b3e3' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'IsActive')) BEGIN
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
            '9f8a22cf-eb42-4f3a-a4bb-76eeca59b3e3',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'IsActive',
            'Is Active',
            'Whether this channel type is active and available for account provisioning and sync.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7cb41346-d326-4404-974d-1134dcf32483' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = '__mj_CreatedAt')) BEGIN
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
            '7cb41346-d326-4404-974d-1134dcf32483',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3b733e8b-e5b3-466c-9648-6fd7a6403cbb' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '3b733e8b-e5b3-466c-9648-6fd7a6403cbb',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2bad81bc-5513-4ef7-969d-890993660244' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'ID')) BEGIN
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
            '2bad81bc-5513-4ef7-969d-890993660244',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'af050841-99d9-417b-8369-0c0e9d88f98a' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'AccountID')) BEGIN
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
            'af050841-99d9-417b-8369-0c0e9d88f98a',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'AccountID',
            'Account ID',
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
            '732C52C9-E214-4011-9292-83C0BFBEB87D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b2bf4f4f-c59a-4049-8075-804fd8b6d8b6' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'OwnerUserID')) BEGIN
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
            'b2bf4f4f-c59a-4049-8075-804fd8b6d8b6',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be678764-d5a7-4bdb-99d2-d6715c6e6ee4' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'ProviderThreadID')) BEGIN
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
            'be678764-d5a7-4bdb-99d2-d6715c6e6ee4',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'ProviderThreadID',
            'Provider Thread ID',
            'Immutable provider-assigned thread or conversation identifier scoped to AccountID.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6d3ceb52-3ce0-4925-b7fe-771059f7c55f' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'Subject')) BEGIN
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
            '6d3ceb52-3ce0-4925-b7fe-771059f7c55f',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'Subject',
            'Subject',
            'Display subject or channel conversation title.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4aa1508c-4e90-4b14-a24e-82c71ed5132a' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'Snippet')) BEGIN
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
            '4aa1508c-4e90-4b14-a24e-82c71ed5132a',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'Snippet',
            'Snippet',
            'Short plain-text preview snippet of the latest message in the thread.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a2cabbb5-4dba-4e62-89ec-8c5d17204706' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'LastMessageAt')) BEGIN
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
            'a2cabbb5-4dba-4e62-89ec-8c5d17204706',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'LastMessageAt',
            'Last Message At',
            'Timestamp with offset of the most recent message in this thread, driving stream sort order.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'sysdatetimeoffset()',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ac76aef8-9766-400b-95b0-a1f5f06022bc' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'UnreadCount')) BEGIN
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
            'ac76aef8-9766-400b-95b0-a1f5f06022bc',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'UnreadCount',
            'Unread Count',
            'Number of unread messages currently in this thread for the owner.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '05d8fe8d-ffa0-4b54-9eaa-f656cec4dabc' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'MessageCount')) BEGIN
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
            '05d8fe8d-ffa0-4b54-9eaa-f656cec4dabc',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'MessageCount',
            'Message Count',
            'Total number of messages hydrated or indexed in this thread.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eec66535-84e1-4f88-a584-cfef1ab5e3c2' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'IsRead')) BEGIN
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
            'eec66535-84e1-4f88-a584-cfef1ab5e3c2',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'IsRead',
            'Is Read',
            'Whether all rendered messages in the thread are marked read.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bd970b03-bc6b-451d-b4b3-e038a12dc83b' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'IsArchived')) BEGIN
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
            'bd970b03-bc6b-451d-b4b3-e038a12dc83b',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'IsArchived',
            'Is Archived',
            'Whether the thread has been archived out of the primary Inbox view.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ad4749ee-7aa4-4e5b-a197-5459789e981d' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'IsStarred')) BEGIN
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
            'ad4749ee-7aa4-4e5b-a197-5459789e981d',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'IsStarred',
            'Is Starred',
            'Whether the user starred/flagged this thread for quick recall.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aa7a9b1f-c796-4ec0-a810-cb52182885a6' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'NeedsReply')) BEGIN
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
            'aa7a9b1f-c796-4ec0-a810-cb52182885a6',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'NeedsReply',
            'Needs Reply',
            'Whether deterministic rules or optional triage flagged this thread as awaiting a reply.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '164ae1ac-0853-431d-ac05-5e9cdc5c7e0e' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'SnoozedUntil')) BEGIN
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
            '164ae1ac-0853-431d-ac05-5e9cdc5c7e0e',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'SnoozedUntil',
            'Snoozed Until',
            'Optional timestamp until which a snoozed thread remains hidden from the active Inbox view.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '42b9dec0-4fc7-44b3-b4c9-da44d19712d1' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'IsExternalAudience')) BEGIN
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
            '42b9dec0-4fc7-44b3-b4c9-da44d19712d1',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'IsExternalAudience',
            'Is External Audience',
            'Whether one or more participants are external to the organization, activating the External-Audience Guardrail.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '29b58ca9-c2cf-4d1e-b697-9bf258dead3e' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'ExternalParticipantsJSON')) BEGIN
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
            '29b58ca9-c2cf-4d1e-b697-9bf258dead3e',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'ExternalParticipantsJSON',
            'External Participants JSON',
            'JSON array of external participant descriptors (name, email, organization) rendered in the External-Audience banner.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '311011d1-1776-4daf-9a46-339232abd8cd' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'AssignedUserID')) BEGIN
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
            '311011d1-1776-4daf-9a46-339232abd8cd',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'AssignedUserID',
            'Assigned User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '43f7869d-3c74-45d2-a795-c45251d5ff6d' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'CollapsedCount')) BEGIN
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
            '43f7869d-3c74-45d2-a795-c45251d5ff6d',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'CollapsedCount',
            'Collapsed Count',
            'Count of low-noise messages folded under deterministic busy-chat restraint.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cee32f1a-67fd-41ef-b33b-49102541160d' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriageCategoryID')) BEGIN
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
            'cee32f1a-67fd-41ef-b33b-49102541160d',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriageCategoryID',
            'Triage Category ID',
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
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '95dce02f-ba94-4cec-96f9-6dacf3183f41' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriagePriority')) BEGIN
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
            '95dce02f-ba94-4cec-96f9-6dacf3183f41',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriagePriority',
            'Triage Priority',
            'Optional priority classification produced by triage: Urgent, High, Normal, or Low.',
            'nvarchar',
            40,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2db014c2-7275-4a92-84fc-323c0b999248' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriageSummary')) BEGIN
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
            '2db014c2-7275-4a92-84fc-323c0b999248',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriageSummary',
            'Triage Summary',
            'Optional concise summary of busy threads produced by the swappable MJ: AI Prompts triage pass.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '163c0298-9ffc-4b58-b842-fe37e8106820' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriagePromptRunID')) BEGIN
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
            '163c0298-9ffc-4b58-b842-fe37e8106820',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriagePromptRunID',
            'Triage Prompt Run ID',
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
            '7C1C98D0-3978-4CE8-8E3F-C90301E59767',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '77c6dc3d-251b-47f4-b5ae-05e59148c82e' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'PromotionState')) BEGIN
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
            '77c6dc3d-251b-47f4-b5ae-05e59148c82e',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'PromotionState',
            'Promotion State',
            'Highest record-attachment governance state on this thread: None, Private Link, or Shared Snapshot.',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a4ea21f7-4e25-461e-85a2-50d93a7f713e' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'DeletionState')) BEGIN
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
            'a4ea21f7-4e25-461e-85a2-50d93a7f713e',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'DeletionState',
            'Deletion State',
            'Double-confirmed source deletion lifecycle state: Active, Hidden Pending Confirm, or Purged.',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '19be20ec-9bbe-414e-b722-606f053547c9' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'FirstConfirmAt')) BEGIN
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
            '19be20ec-9bbe-414e-b722-606f053547c9',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'FirstConfirmAt',
            'First Confirm At',
            'Timestamp of the first witnessed provider-not-found probe before the 24h second-confirmation purge window.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ac4303aa-e8ac-4ef3-ab30-3766580c4f11' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'LegalHold')) BEGIN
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
            'ac4303aa-e8ac-4ef3-ab30-3766580c4f11',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'LegalHold',
            'Legal Hold',
            'When set to 1, supersedes all TTL eviction, deletion sweeps, and disconnect purge paths.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3fcbf403-3c93-4e11-892e-4a55d601d9ff' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'Status')) BEGIN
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
            '3fcbf403-3c93-4e11-892e-4a55d601d9ff',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'Status',
            'Status',
            'Operational mailbox bucket for this thread: Open, Archived, Snoozed, or Trash.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Open',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f1e82024-1727-4e69-93f0-972613695b13' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = '__mj_CreatedAt')) BEGIN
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
            'f1e82024-1727-4e69-93f0-972613695b13',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2a20b190-705b-489a-bfd1-3f67de590672' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '2a20b190-705b-489a-bfd1-3f67de590672',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '034e7296-f1ba-4c69-adfb-6a99aade6660' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'ID')) BEGIN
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
            '034e7296-f1ba-4c69-adfb-6a99aade6660',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '808ee7aa-be76-4336-bf28-509f5ed6785e' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'Name')) BEGIN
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
            '808ee7aa-be76-4336-bf28-509f5ed6785e',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'Name',
            'Name',
            'Canonical unique name of the promotion sink.',
            'nvarchar',
            200,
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '56c95d03-d431-4439-b5c6-16d460cb2b01' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'DisplayName')) BEGIN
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
            '56c95d03-d431-4439-b5c6-16d460cb2b01',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'DisplayName',
            'Display Name',
            'Human-facing label rendered in the Attach-to-Record sink selector.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be70987e-d1fc-415e-b2f4-0a267fd2513a' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'Description')) BEGIN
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
            'be70987e-d1fc-415e-b2f4-0a267fd2513a',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'Description',
            'Description',
            'Description of where and how promoted immutable snapshots are persisted by this sink.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3ac644c2-0297-4f24-b147-171ef531ac41' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'DriverClass')) BEGIN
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
            '3ac644c2-0297-4f24-b147-171ef531ac41',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'DriverClass',
            'Driver Class',
            'ClassFactory registration key implementing BaseInboxPromotionSink via @RegisterClass.',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e7e9a402-985e-47a3-8292-29d7b1558179' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'TargetEntitiesJSON')) BEGIN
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
            'e7e9a402-985e-47a3-8292-29d7b1558179',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'TargetEntitiesJSON',
            'Target Entities JSON',
            'Optional JSON allowlist of target entity names supported by this sink (NULL allows any readable entity).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '710d7097-7657-48af-a129-b9fae0465426' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'SupportsRedaction')) BEGIN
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
            '710d7097-7657-48af-a129-b9fae0465426',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'SupportsRedaction',
            'Supports Redaction',
            'Whether this sink supports click-to-redact TextQuoteAnchor redactions on promoted snapshots.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '89ef3369-288d-4466-9e96-c9e0ccbf09a6' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'SupportsWORM')) BEGIN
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
            '89ef3369-288d-4466-9e96-c9e0ccbf09a6',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'SupportsWORM',
            'Supports WORM',
            'Whether this sink enforces write-once-read-many archival retention semantics.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f95b54ee-5c6d-452c-a25c-c7ad3819b60f' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = 'IsActive')) BEGIN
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
            'f95b54ee-5c6d-452c-a25c-c7ad3819b60f',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
            'IsActive',
            'Is Active',
            'Whether this promotion sink is active and selectable during Attach-to-Record flows.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eca29104-7416-4405-9fda-4038c999323d' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = '__mj_CreatedAt')) BEGIN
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
            'eca29104-7416-4405-9fda-4038c999323d',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f4841e0b-a9eb-4c55-a49c-d87d56208475' OR (EntityID = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'f4841e0b-a9eb-4c55-a49c-d87d56208475',
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', -- Entity: MJ: Inbox Promotion Sinks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fbae8814-7cd4-41f6-86dc-246d8d900a87' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'ID')) BEGIN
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
            'fbae8814-7cd4-41f6-86dc-246d8d900a87',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ee98b971-93e0-4c68-9e7b-d72e773ff713' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'Name')) BEGIN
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
            'ee98b971-93e0-4c68-9e7b-d72e773ff713',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'Name',
            'Name',
            'Display name of the inbox category (e.g., Action Required, Waiting On, Member Inquiry, Deal / Renewal).',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6d0b2191-d4a3-4778-82d3-d504073eafe4' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'Description')) BEGIN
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
            '6d0b2191-d4a3-4778-82d3-d504073eafe4',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'Description',
            'Description',
            'Classification criteria and description passed to triage rules and prompts so categorization stays crisp and consistent.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e879f9f4-7adc-4cdf-921b-57eaa38aa125' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'ParentID')) BEGIN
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
            'e879f9f4-7adc-4cdf-921b-57eaa38aa125',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'ParentID',
            'Parent ID',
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
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '894e5975-62a1-4799-bd57-405f1972e912' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'Icon')) BEGIN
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
            '894e5975-62a1-4799-bd57-405f1972e912',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'Icon',
            'Icon',
            'FontAwesome icon class rendered beside this category in filters and badges.',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '95c6e365-3cd2-458e-8b52-3b5edb5735f7' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'ColorToken')) BEGIN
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
            '95c6e365-3cd2-458e-8b52-3b5edb5735f7',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'ColorToken',
            'Color Token',
            'Semantic CSS design token name (e.g., --mj-status-warning, --mj-brand-primary) used for category accents.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fc037e81-473f-4620-ab68-fdf44c50f55d' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'SortOrder')) BEGIN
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
            'fc037e81-473f-4620-ab68-fdf44c50f55d',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'SortOrder',
            'Sort Order',
            'Display sort order within the category list (lower appears first).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6d65dcb5-0fd8-485c-8df4-cab30b8719b9' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'OwnerUserID')) BEGIN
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
            '6d65dcb5-0fd8-485c-8df4-cab30b8719b9',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '09518135-93e4-4751-bd22-75feea7fee01' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = '__mj_CreatedAt')) BEGIN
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
            '09518135-93e4-4751-bd22-75feea7fee01',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3ca9f21d-4ac6-4773-b886-134789f0192f' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '3ca9f21d-4ac6-4773-b886-134789f0192f',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '33cc92d5-aede-4eb4-828b-14db813f83d5' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'ID')) BEGIN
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
            '33cc92d5-aede-4eb4-828b-14db813f83d5',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '84f886e2-34c5-4902-b0c7-e0eafa15eeba' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'ThreadID')) BEGIN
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
            '84f886e2-34c5-4902-b0c7-e0eafa15eeba',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'ThreadID',
            'Thread ID',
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
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7719585a-dfb6-4dea-88d3-ce0f5b652741' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'MessageID')) BEGIN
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
            '7719585a-dfb6-4dea-88d3-ce0f5b652741',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'MessageID',
            'Message ID',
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
            '70907986-0493-4DF3-BB58-F475214FABE3',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '46fcad68-4c6a-4239-95a2-5b78598505e4' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'ResolvedForUserID')) BEGIN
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
            '46fcad68-4c6a-4239-95a2-5b78598505e4',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'ResolvedForUserID',
            'Resolved For User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '87a7e36b-c79f-42fe-9ff0-6bb2d8facb9f' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'TargetEntityID')) BEGIN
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
            '87a7e36b-c79f-42fe-9ff0-6bb2d8facb9f',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'TargetEntityID',
            'Target Entity ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6239eac-5dad-48d3-9868-052ac05d2510' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'TargetRecordID')) BEGIN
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
            'b6239eac-5dad-48d3-9868-052ac05d2510',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'TargetRecordID',
            'Target Record ID',
            'Polymorphic target business record primary key paired with TargetEntityID (EntityIDFieldName declared in metadata).',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2258b687-b3b3-484d-a753-362af870eb24' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'TargetDisplayName')) BEGIN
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
            '2258b687-b3b3-484d-a753-362af870eb24',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'TargetDisplayName',
            'Target Display Name',
            'Cached display label of the linked target record; always re-verified under live RLS/FLS prior to rendering.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e50e3d3d-5d51-45c1-916e-e1f978d24d75' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'LinkKind')) BEGIN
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
            'e50e3d3d-5d51-45c1-916e-e1f978d24d75',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'LinkKind',
            'Link Kind',
            'Visibility and binding tier: Inline T0 (owner overlay), Private Link (owner-only record pointer), or Shared Snapshot (immutable team record).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Inline T0',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '28bec94c-49fc-4d74-be9f-2e44ae8e8619' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'ResolverID')) BEGIN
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
            '28bec94c-49fc-4d74-be9f-2e44ae8e8619',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'ResolverID',
            'Resolver ID',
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
            '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7044f823-4f7f-4bfa-bc42-a40cc392789e' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'TextQuoteAnchorJSON')) BEGIN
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
            '7044f823-4f7f-4bfa-bc42-a40cc392789e',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'TextQuoteAnchorJSON',
            'Text Quote Anchor JSON',
            'W3C TextQuoteAnchor JSON (Exact, Prefix, Suffix, and keyed HMAC-SHA-256 CanonicalDigest) surviving message edits via Reanchor().',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4e181465-b7e3-4e79-bd13-f78e42bed773' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'Confidence')) BEGIN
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
            '4e181465-b7e3-4e79-bd13-f78e42bed773',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'Confidence',
            'Confidence',
            'Normalized match confidence between 0.0000 and 1.0000.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd382e2f0-bc30-4bce-a8a5-1ccfbfb22582' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'State')) BEGIN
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
            'd382e2f0-bc30-4bce-a8a5-1ccfbfb22582',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'State',
            'State',
            'Link lifecycle and user feedback state: Active, Confirmed, Dismissed, Corrected, or Retracted.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '21236337-695d-4346-8000-7780684c057a' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'PromotionSinkID')) BEGIN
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
            '21236337-695d-4346-8000-7780684c057a',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'PromotionSinkID',
            'Promotion Sink ID',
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
            '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f326fc94-10a1-4fc1-87b3-f52c37ef8df9' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'SinkRecordID')) BEGIN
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
            'f326fc94-10a1-4fc1-87b3-f52c37ef8df9',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'SinkRecordID',
            'Sink Record ID',
            'Record identifier returned by the target BaseInboxPromotionSink upon Shared Snapshot persistence.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fa0a51ba-7525-41f6-9ca7-68ce0b57a116' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'RedactedSnapshotText')) BEGIN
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
            'fa0a51ba-7525-41f6-9ca7-68ce0b57a116',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'RedactedSnapshotText',
            'Redacted Snapshot Text',
            'Immutable post-redaction snapshot body written for Shared Snapshot promotions (with owner inline links stripped).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b02f9f26-0ab8-4fef-a62e-745ea84b0a55' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'RedactionsJSON')) BEGIN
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
            'b02f9f26-0ab8-4fef-a62e-745ea84b0a55',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'RedactionsJSON',
            'Redactions JSON',
            'JSON array of applied click-to-redact TextQuoteAnchor spans and replacement labels.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '31935eb3-0850-4e5a-969f-0cc3ea99e056' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'PreflightWarningsJSON')) BEGIN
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
            '31935eb3-0850-4e5a-969f-0cc3ea99e056',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'PreflightWarningsJSON',
            'Preflight Warnings JSON',
            'JSON array of Pre-Flight governance scan findings (Blocking/Warning) and human acknowledgments recorded at promotion time.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '53e9bdb2-4fa9-4016-90dd-57456b5762e0' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'PromotedAt')) BEGIN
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
            '53e9bdb2-4fa9-4016-90dd-57456b5762e0',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'PromotedAt',
            'Promoted At',
            'Timestamp with offset when this link was promoted to a Shared Snapshot.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '229101e2-aeb2-4f35-8541-32ee8a8510b3' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = '__mj_CreatedAt')) BEGIN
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
            '229101e2-aeb2-4f35-8541-32ee8a8510b3',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'daa72986-e7d6-4249-84b4-6163a8feb545' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'daa72986-e7d6-4249-84b4-6163a8feb545',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a1e27426-944b-40ea-b565-31d8ba9e51a5' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ID')) BEGIN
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
            'a1e27426-944b-40ea-b565-31d8ba9e51a5',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9294fb10-c737-4870-8502-7a5690cb29ad' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ChannelTypeID')) BEGIN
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
            '9294fb10-c737-4870-8502-7a5690cb29ad',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ChannelTypeID',
            'Channel Type ID',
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
            '6F39480F-4906-4558-941F-29F431B3BA3E',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '98f01a22-a782-47cb-8d13-bb81bc8910aa' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'OwnerUserID')) BEGIN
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
            '98f01a22-a782-47cb-8d13-bb81bc8910aa',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6ff1b96c-cd74-4cde-8ca3-911eea60f1f2' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'UserConnectedAccountID')) BEGIN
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
            '6ff1b96c-cd74-4cde-8ca3-911eea60f1f2',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'UserConnectedAccountID',
            'User Connected Account ID',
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
            'B37E9516-3933-4B91-899B-9B192F025C71',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '102914b4-b328-4b5e-bec2-7c88d43e65c3' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'CredentialID')) BEGIN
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
            '102914b4-b328-4b5e-bec2-7c88d43e65c3',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'CredentialID',
            'Credential ID',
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
            '7E023DDF-82C6-4B0C-9650-8D35699B9FD0',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '105b8cf1-8ff6-4edd-90b1-b096bb6d3d0b' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'AccountScope')) BEGIN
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
            '105b8cf1-8ff6-4edd-90b1-b096bb6d3d0b',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'AccountScope',
            'Account Scope',
            'Ownership scope of the account: Personal (owner-only), Org Shared (RBAC-governed shared mailbox/queue), or Native Virtual (native MJ Collaboration/OpenApp).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Personal',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b19189b6-e137-41cb-9993-9ae21cade001' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'DisplayLabel')) BEGIN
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
            'b19189b6-e137-41cb-9993-9ae21cade001',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'DisplayLabel',
            'Display Label',
            'Human-readable label shown in the Inbox left rail and compose account selector.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '657ecd51-e11d-4d98-bf0c-23bd973af0fc' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'AddressOrHandle')) BEGIN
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
            '657ecd51-e11d-4d98-bf0c-23bd973af0fc',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'AddressOrHandle',
            'Address Or Handle',
            'Email address, workspace handle, or virtual channel identifier for this account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3167e373-750f-4f50-9a6b-8b6b61d3de0a' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'SyncCursorJSON')) BEGIN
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
            '3167e373-750f-4f50-9a6b-8b6b61d3de0a',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'SyncCursorJSON',
            'Sync Cursor JSON',
            'Provider-specific incremental delta sync cursor or watermark JSON.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cce684a1-8cb9-490f-ad7a-31718b7bed04' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'SyncPolicyJSON')) BEGIN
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
            'cce684a1-8cb9-490f-ad7a-31718b7bed04',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'SyncPolicyJSON',
            'Sync Policy JSON',
            'Per-account sync options JSON (read-sync clamp, folder allowlist, local fixture path/source kind, cache TTL override).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd11bb272-6e86-4e05-9292-9d90343eeacc' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'HealthStatus')) BEGIN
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
            'd11bb272-6e86-4e05-9292-9d90343eeacc',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'HealthStatus',
            'Health Status',
            'Current sync health status: Healthy, Reauth Required, Throttled, or Disconnected.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Healthy',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3dace963-e8de-4831-8577-10ff67b7377c' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'LastSyncError')) BEGIN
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
            '3dace963-e8de-4831-8577-10ff67b7377c',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'LastSyncError',
            'Last Sync Error',
            'Sanitized diagnostic error from the most recent failed sync attempt, if any.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e3bc04db-f4bf-44e9-b8a5-f9d5aa0b4535' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'LastSyncedAt')) BEGIN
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
            'e3bc04db-f4bf-44e9-b8a5-f9d5aa0b4535',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'LastSyncedAt',
            'Last Synced At',
            'Timestamp with offset of the last successful incremental sync.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be6e032b-c83d-4548-8d32-09059f06eed0' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'IsActive')) BEGIN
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
            'be6e032b-c83d-4548-8d32-09059f06eed0',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'IsActive',
            'Is Active',
            'Whether this connected inbox account is active and participating in sync and stream queries.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6d123553-1684-44b6-8121-f14f05a24be2' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = '__mj_CreatedAt')) BEGIN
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
            '6d123553-1684-44b6-8121-f14f05a24be2',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ae5710c0-54dd-4ef1-a783-cc8e19109b6a' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'ae5710c0-54dd-4ef1-a783-cc8e19109b6a',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9bf0a020-5caf-4a1c-8ea9-d92b3a7c6a2b' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'ID')) BEGIN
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
            '9bf0a020-5caf-4a1c-8ea9-d92b3a7c6a2b',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd72b249b-54e6-4910-88e6-2ac91ef01350' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'Name')) BEGIN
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
            'd72b249b-54e6-4910-88e6-2ac91ef01350',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'Name',
            'Name',
            'Canonical unique name of the inbox agent extension.',
            'nvarchar',
            200,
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fffef235-e6cb-4249-9072-2994b6afd274' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'DisplayName')) BEGIN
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
            'fffef235-e6cb-4249-9072-2994b6afd274',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'DisplayName',
            'Display Name',
            'Human-facing extension title shown in the opt-in Agent Extensions menu.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3a6d4e4f-7833-4f69-ae56-8f0109c326b2' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'Description')) BEGIN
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
            '3a6d4e4f-7833-4f69-ae56-8f0109c326b2',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'Description',
            'Description',
            'Description of what this agent extension contributes when explicitly enabled.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7fb1d672-d607-4bdc-96da-924f457cc079' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'DriverClass')) BEGIN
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
            '7fb1d672-d607-4bdc-96da-924f457cc079',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'DriverClass',
            'Driver Class',
            'ClassFactory registration key implementing BaseInboxAgentExtension via @RegisterClass.',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fca054a9-217c-481e-a3b6-168183ebd5cd' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'AIAgentID')) BEGIN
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
            'fca054a9-217c-481e-a3b6-168183ebd5cd',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'AIAgentID',
            'AI Agent ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1a85b2f3-2ba5-4074-bbd5-ec1e33a7cc83' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'UISlotsJSON')) BEGIN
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
            '1a85b2f3-2ba5-4074-bbd5-ec1e33a7cc83',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'UISlotsJSON',
            'UI Slots JSON',
            'JSON array of UI Contribution Slots targeted by this extension (TopBannerSlot, InlineThreadSlot, RightRailSlot).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3af390eb-af52-45b8-9776-9e97d3add1d2' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'SubscribedEventsJSON')) BEGIN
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
            '3af390eb-af52-45b8-9776-9e97d3add1d2',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'SubscribedEventsJSON',
            'Subscribed Events JSON',
            'JSON array of typed Inbox lifecycle events subscribed by this extension.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '01eb2ae3-303e-4143-ae72-48b856e33726' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'RequiredScopesJSON')) BEGIN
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
            '01eb2ae3-303e-4143-ae72-48b856e33726',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'RequiredScopesJSON',
            'Required Scopes JSON',
            'JSON array of principal-scoped permission scopes requested by this extension (never permits bypassing server monotonic governance).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9c0ee53b-a410-4266-964f-3c2d83ee378d' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'Priority')) BEGIN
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
            '9c0ee53b-a410-4266-964f-3c2d83ee378d',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'Priority',
            'Priority',
            'Slot rendering and event dispatch priority order (lower executes first).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd8b17645-30ef-441d-81a7-4815bb815509' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'IsEnabled')) BEGIN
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
            'd8b17645-30ef-441d-81a7-4815bb815509',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'IsEnabled',
            'Is Enabled',
            'Opt-in enable switch (defaults to 0 so Pure Primitive renders 0px AI chrome when unused).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0fb17f19-b924-4b50-bb74-76629a5812ae' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = '__mj_CreatedAt')) BEGIN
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
            '0fb17f19-b924-4b50-bb74-76629a5812ae',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be5ef4fe-2f6d-4217-874d-cd9e35bb0ed2' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'be5ef4fe-2f6d-4217-874d-cd9e35bb0ed2',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd08abbaa-4074-4b29-a114-f7e05c1c8ab7' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'ID')) BEGIN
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
            'd08abbaa-4074-4b29-a114-f7e05c1c8ab7',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2606d26a-d9bc-49ee-80d0-a34d3a226770' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'OwnerUserID')) BEGIN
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
            '2606d26a-d9bc-49ee-80d0-a34d3a226770',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '484b364a-b71e-40a3-bbe7-2d061c51c7b3' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'Scope')) BEGIN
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
            '484b364a-b71e-40a3-bbe7-2d061c51c7b3',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'Scope',
            'Scope',
            'Rule governance scope: User (personal), Org Default (overridable), or Org Lock (non-overridable).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'User',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dd0712f0-0121-4132-bbb2-856e147ed4dd' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'Name')) BEGIN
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
            'dd0712f0-0121-4132-bbb2-856e147ed4dd',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'Name',
            'Name',
            'Human-readable rule title displayed in the Deterministic Inbox Rules panel.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '14114600-a364-4425-9fb1-d7db200a6cea' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'Description')) BEGIN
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
            '14114600-a364-4425-9fb1-d7db200a6cea',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'Description',
            'Description',
            'Optional explanation of the rule purpose and trigger criteria.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '92475603-337a-468e-a060-33c96eeee1c7' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'Priority')) BEGIN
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
            '92475603-337a-468e-a060-33c96eeee1c7',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'Priority',
            'Priority',
            'Deterministic evaluation order (lower numbers execute first).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '20f3877c-62fa-493e-832c-35248219e111' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'ConditionsJSON')) BEGIN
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
            '20f3877c-62fa-493e-832c-35248219e111',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'ConditionsJSON',
            'Conditions JSON',
            'Structured JSON predicate specification matching sender domain, channel type, subject, headers, or mention flags.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a54516e2-fd8f-4e5e-8247-5628f9865470' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'ActionsJSON')) BEGIN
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
            'a54516e2-fd8f-4e5e-8247-5628f9865470',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'ActionsJSON',
            'Actions JSON',
            'Structured JSON action list applied deterministically when ConditionsJSON matches.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c6702dfe-7bd4-418a-a450-b87d56bf05cf' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'IsActive')) BEGIN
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
            'c6702dfe-7bd4-418a-a450-b87d56bf05cf',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'IsActive',
            'Is Active',
            'Whether this deterministic rule is currently active.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dc9d27d3-bfbc-4779-93a6-a20c9bdb9070' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = '__mj_CreatedAt')) BEGIN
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
            'dc9d27d3-bfbc-4779-93a6-a20c9bdb9070',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '787d92fc-126a-447e-9b3a-dddff7949bf0' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '787d92fc-126a-447e-9b3a-dddff7949bf0',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a65b865c-4932-41f2-ad19-31c92f8fb295' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'ID')) BEGIN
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
            'a65b865c-4932-41f2-ad19-31c92f8fb295',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '950275bb-3f99-49ed-a3fb-18aa1ec6e4fb' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'Name')) BEGIN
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
            '950275bb-3f99-49ed-a3fb-18aa1ec6e4fb',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'Name',
            'Name',
            'Human-readable policy name (e.g., Organization Default Policy, Sales Department Policy, User Override).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b111380d-3d22-440f-8716-565fba7cb25f' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'Description')) BEGIN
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
            'b111380d-3d22-440f-8716-565fba7cb25f',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'Description',
            'Description',
            'Administrative summary of the governance rules and intent captured by this policy tier.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c800f04e-23c5-481e-8baa-a2dc8e31980b' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'ScopeLevel')) BEGIN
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
            'c800f04e-23c5-481e-8baa-a2dc8e31980b',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'ScopeLevel',
            'Scope Level',
            'Monotonic hierarchy tier: Organization (highest ceiling), Department, Role, or User (narrowest override).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Organization',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '97bc43aa-f96f-4213-836f-52a5589a37b6' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'RoleID')) BEGIN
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
            '97bc43aa-f96f-4213-836f-52a5589a37b6',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'RoleID',
            'Role ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b1f3cb4d-935f-4c5f-8ca5-596a79a02578' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'UserID')) BEGIN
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
            'b1f3cb4d-935f-4c5f-8ca5-596a79a02578',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'UserID',
            'User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '09cd1d0b-aa4d-42e8-a6cf-84f6dffa2c83' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DepartmentKey')) BEGIN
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
            '09cd1d0b-aa4d-42e8-a6cf-84f6dffa2c83',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DepartmentKey',
            'Department Key',
            'Department identifier targeted when ScopeLevel is Department (NULL for other scope levels).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9fde2988-baf0-4be0-9662-9c1a1bfc6a92' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'Priority')) BEGIN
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
            '9fde2988-baf0-4be0-9662-9c1a1bfc6a92',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'Priority',
            'Priority',
            'Tie-breaking priority among peer policies within the same tier (lower executes first; monotonic intersection takes the strictest bound across all matching tiers).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aebbafff-75c4-493d-aea7-2ea04f0d6706' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'AllowExternalAutoSend')) BEGIN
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
            'aebbafff-75c4-493d-aea7-2ea04f0d6706',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'AllowExternalAutoSend',
            'Allow External Auto Send',
            'Whether autonomous agents may send messages to external recipients without prior approval (monotonic AND across tiers; defaults to 0).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd24ecec6-a342-476d-8e39-708984ceb127' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'AllowInternalAutoSend')) BEGIN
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
            'd24ecec6-a342-476d-8e39-708984ceb127',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'AllowInternalAutoSend',
            'Allow Internal Auto Send',
            'Whether autonomous agents may send messages to internal recipients (monotonic AND across tiers; defaults to 0).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '26dbd967-1e9e-4d42-b080-11772bfdf1c1' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'AllowAgentDrafting')) BEGIN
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
            '26dbd967-1e9e-4d42-b080-11772bfdf1c1',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'AllowAgentDrafting',
            'Allow Agent Drafting',
            'Whether agents and the composer Draft Reply button may generate editable reply drafts (monotonic AND across tiers).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b33613f2-f293-4bdc-9022-16d572b56fe1' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'RequireApprovalForExternal')) BEGIN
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
            'b33613f2-f293-4bdc-9022-16d572b56fe1',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'RequireApprovalForExternal',
            'Require Approval For External',
            'Whether external sends initiated by agents require an explicit human approval request before dispatch (monotonic OR across tiers; defaults to 1).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ce9d555a-00f7-43a0-be6e-f1c5b7431ff2' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'MaxAutoSendsPerHour')) BEGIN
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
            'ce9d555a-00f7-43a0-be6e-f1c5b7431ff2',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'MaxAutoSendsPerHour',
            'Max Auto Sends Per Hour',
            'Hourly cap on agent-initiated sends per user (monotonic MIN across tiers; 0 disables autonomous sends).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3e43fe76-2487-45d8-b307-ca64c3e94e7e' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'UndoWindowSeconds')) BEGIN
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
            '3e43fe76-2487-45d8-b307-ca64c3e94e7e',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'UndoWindowSeconds',
            'Undo Window Seconds',
            'Minimum Server Undo Outbox grace period in seconds before outbound delivery dispatches (monotonic MAX across tiers; defaults to 10s).',
            'int',
            4,
            10,
            0,
            0,
            '(10)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cee19d35-b7d8-405d-9f84-86b6e735c309' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'ReadDwellMs')) BEGIN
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
            'cee19d35-b7d8-405d-9f84-86b6e735c309',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'ReadDwellMs',
            'Read Dwell Ms',
            'Dwell duration in milliseconds before opening a thread triggers bidirectional mark-as-read (defaults to 1500ms).',
            'int',
            4,
            10,
            0,
            0,
            '(1500)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b4316c5-244e-4a13-bc88-ddd95441fdf0' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'BusyChatCollapseThreshold')) BEGIN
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
            '1b4316c5-244e-4a13-bc88-ddd95441fdf0',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'BusyChatCollapseThreshold',
            'Busy Chat Collapse Threshold',
            'Minimum unmentioned chat messages per hour in a room before busy-chat collapse activates (defaults to 5).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e5aa4a3e-a546-4c38-8473-73c30444df8f' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'BodyRetentionDays')) BEGIN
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
            'e5aa4a3e-a546-4c38-8473-73c30444df8f',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'BodyRetentionDays',
            'Body Retention Days',
            'Maximum encrypted body cache retention days (monotonic MIN across tiers; defaults to 90 days).',
            'int',
            4,
            10,
            0,
            0,
            '(90)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be9a3639-0385-4312-a617-d16048e14dbc' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'AllowedChannelTypeIDsJSON')) BEGIN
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
            'be9a3639-0385-4312-a617-d16048e14dbc',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'AllowedChannelTypeIDsJSON',
            'Allowed Channel Type I Ds JSON',
            'Optional JSON array of InboxChannelType IDs permitted by this policy tier (monotonic set intersection across tiers; NULL = unrestricted at this tier).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a9313d47-018d-4b64-80b3-487a6f2fb5ff' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'EnableAITriage')) BEGIN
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
            'a9313d47-018d-4b64-80b3-487a6f2fb5ff',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'EnableAITriage',
            'Enable AI Triage',
            'Whether the fast swappable MJ: AI Prompts triage pass runs after message hydration (0 = pure $0 deterministic mode; monotonic AND if Org disables AI triage).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '251bd908-661c-4f0a-8f1d-2896e784d99d' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultTriagePromptID')) BEGIN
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
            '251bd908-661c-4f0a-8f1d-2896e784d99d',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultTriagePromptID',
            'Default Triage Prompt ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '551f33d3-7378-491d-994d-e037bac53478' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultDraftPromptID')) BEGIN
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
            '551f33d3-7378-491d-994d-e037bac53478',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultDraftPromptID',
            'Default Draft Prompt ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8d589f89-9dc7-466b-ac44-6991eca533e1' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultEntityLinkPromptID')) BEGIN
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
            '8d589f89-9dc7-466b-ac44-6991eca533e1',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultEntityLinkPromptID',
            'Default Entity Link Prompt ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '91470144-15b1-469a-a482-7d16f8e60a37' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'ConfigJSON')) BEGIN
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
            '91470144-15b1-469a-a482-7d16f8e60a37',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'ConfigJSON',
            'Config JSON',
            'Additional extensible policy configuration JSON (e.g., internal domain list, custom DLP patterns, quiet hours).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '15de9038-5c80-41a2-ab43-307e7a2a5dc4' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'IsActive')) BEGIN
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
            '15de9038-5c80-41a2-ab43-307e7a2a5dc4',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'IsActive',
            'Is Active',
            'Whether this governance policy record is active during effective policy resolution.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f59efec3-5a97-4962-b5a9-ca56ed683aaf' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = '__mj_CreatedAt')) BEGIN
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
            'f59efec3-5a97-4962-b5a9-ca56ed683aaf',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aecb2182-e179-437e-aa40-065e84fc5078' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'aecb2182-e179-437e-aa40-065e84fc5078',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4316e68d-8f92-42b2-9238-b4be2eb1d87b' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ID')) BEGIN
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
            '4316e68d-8f92-42b2-9238-b4be2eb1d87b',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'feb72978-b934-438e-a9ab-af76c8528e31' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ThreadID')) BEGIN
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
            'feb72978-b934-438e-a9ab-af76c8528e31',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ThreadID',
            'Thread ID',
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
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ef505017-4447-4ccc-b6e5-0f7c96014ded' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AccountID')) BEGIN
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
            'ef505017-4447-4ccc-b6e5-0f7c96014ded',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AccountID',
            'Account ID',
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
            '732C52C9-E214-4011-9292-83C0BFBEB87D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3ce6cb45-1b19-48f8-aef6-346882134a42' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'OwnerUserID')) BEGIN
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
            '3ce6cb45-1b19-48f8-aef6-346882134a42',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fc9921fd-76d2-41e0-974e-5967f3009fac' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ProviderMessageID')) BEGIN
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
            'fc9921fd-76d2-41e0-974e-5967f3009fac',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ProviderMessageID',
            'Provider Message ID',
            'Immutable provider message identifier (e.g., Graph ImmutableId, Gmail message ID, Slack ts, or local fixture ID) scoped to AccountID.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f4ee1f31-acb7-4cd5-9bfe-09a9a58c9a40' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'Direction')) BEGIN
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
            'f4ee1f31-acb7-4cd5-9bfe-09a9a58c9a40',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'Direction',
            'Direction',
            'Message traffic direction: Inbound or Outbound.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Inbound',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8cde5fc5-44ca-4881-9dcc-bcde0d6506b4' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'MessageKind')) BEGIN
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
            '8cde5fc5-44ca-4881-9dcc-bcde0d6506b4',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'MessageKind',
            'Message Kind',
            'Composition kind: Original (new compose), Reply, Reply All, Forward, or Draft.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Original',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '09db84cf-5bd7-485b-b501-2e4e1de74acd' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AuthoredBy')) BEGIN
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
            '09db84cf-5bd7-485b-b501-2e4e1de74acd',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AuthoredBy',
            'Authored By',
            'Authorship provenance for governance & DLP enforcement: Human, Agent Draft Unedited, Agent Draft Edited, Agent Auto Send, or External Sender.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'External Sender',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6bcd71d5-e5a6-4d2b-a6e4-4ffebadd2233' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SourceChannelKind')) BEGIN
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
            '6bcd71d5-e5a6-4d2b-a6e4-4ffebadd2233',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SourceChannelKind',
            'Source Channel Kind',
            'Normalized source modality: Email, Calendar, Slack, Teams, Collaboration, Shared Mailbox, Community, Portal, Ticket, or Other.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Email',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9769bae8-8847-4c85-9238-67c80f69b6de' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SenderName')) BEGIN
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
            '9769bae8-8847-4c85-9238-67c80f69b6de',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SenderName',
            'Sender Name',
            'Display name of the message sender.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '271f0d26-81ba-4512-ae0b-7ed8ac7108b4' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SenderAddress')) BEGIN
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
            '271f0d26-81ba-4512-ae0b-7ed8ac7108b4',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SenderAddress',
            'Sender Address',
            'Email address, handle, or channel address of the message sender.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '301d3d3a-230b-4678-bb35-ac334e2cef9c' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'RecipientsJSON')) BEGIN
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
            '301d3d3a-230b-4678-bb35-ac334e2cef9c',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'RecipientsJSON',
            'Recipients JSON',
            'JSON object containing To, CC, and BCC recipient arrays with name, address, and external classification.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd4729acc-79f7-4eda-9a8c-9512165599f1' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'Subject')) BEGIN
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
            'd4729acc-79f7-4eda-9a8c-9512165599f1',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'Subject',
            'Subject',
            'Message-level subject line.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6ea44ed-6fcf-47c7-9821-e9a930252109' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'BodyPlainText')) BEGIN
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
            'b6ea44ed-6fcf-47c7-9821-e9a930252109',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'BodyPlainText',
            'Body Plain Text',
            'Canonical plain-text body used for deterministic T0 entity anchoring, search, and pre-flight scanning.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '36205417-5f58-4a2a-a5f9-0e6ea209e5df' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'BodyHTML')) BEGIN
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
            '36205417-5f58-4a2a-a5f9-0e6ea209e5df',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'BodyHTML',
            'Body HTML',
            'Sanitized HTML body rendered inside a strict sandboxed container.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6c750dd8-027a-44ca-8ece-d3371217b591' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'CanonicalDigest')) BEGIN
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
            '6c750dd8-027a-44ca-8ece-d3371217b591',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'CanonicalDigest',
            'Canonical Digest',
            'Keyed HMAC-SHA-256 digest of BodyPlainText used to verify TextQuoteAnchor integrity and trigger re-anchoring on edited messages.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0f60cac3-c1a9-44be-b365-2e0f000250e5' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AttachmentsJSON')) BEGIN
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
            '0f60cac3-c1a9-44be-b365-2e0f000250e5',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AttachmentsJSON',
            'Attachments JSON',
            'JSON array of attachment metadata (opaque AttachmentKey, filename, MIME type, byte size, AV scan status).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '966bcabb-cadc-4b27-b4d5-96b29ec74f46' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'SentAt')) BEGIN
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
            '966bcabb-cadc-4b27-b4d5-96b29ec74f46',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'SentAt',
            'Sent At',
            'Timestamp with offset when the message was sent by its author.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1e23e52f-6abe-439a-854a-67551086466c' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ReceivedAt')) BEGIN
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
            '1e23e52f-6abe-439a-854a-67551086466c',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ReceivedAt',
            'Received At',
            'Timestamp with offset when the message was received or ingested.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9ede075e-a6cb-4270-8bad-2a30bc9a7a66' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'IsRead')) BEGIN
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
            '9ede075e-a6cb-4270-8bad-2a30bc9a7a66',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'IsRead',
            'Is Read',
            'Per-message read flag synchronized according to the channel provider ReadState capability.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ee2aaa5d-ce23-412f-94ae-07aa23b2c859' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'IsDraft')) BEGIN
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
            'ee2aaa5d-ce23-412f-94ae-07aa23b2c859',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'IsDraft',
            'Is Draft',
            'Whether this record represents an unsent draft (human-authored or AI-drafted).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ae136949-a22a-470e-92f5-1f2dbd048417' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'OutboxState')) BEGIN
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
            'ae136949-a22a-470e-92f5-1f2dbd048417',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'OutboxState',
            'Outbox State',
            'Server Undo Outbox & approval pipeline state: None, Queued Undo, Sent, Cancelled, or Pending Approval.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e7d30941-b1e4-4cba-86b3-837218dbef0c' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'OutboxSendsAt')) BEGIN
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
            'e7d30941-b1e4-4cba-86b3-837218dbef0c',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'OutboxSendsAt',
            'Outbox Sends At',
            'Scheduled dispatch timestamp after the configurable Server Undo Outbox grace window elapses.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0bcf36b0-aade-4af0-adf8-a2691feb524b' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'AudienceHash')) BEGIN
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
            '0bcf36b0-aade-4af0-adf8-a2691feb524b',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'AudienceHash',
            'Audience Hash',
            'Server-computed HMAC over the normalized recipient set verified at send time to defeat TOCTOU external-recipient changes.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '64457ddb-d408-427b-ad89-b46f9cfb33ed' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ExternalAcknowledged')) BEGIN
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
            '64457ddb-d408-427b-ad89-b46f9cfb33ed',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ExternalAcknowledged',
            'External Acknowledged',
            'Whether the human sender explicitly acknowledged the External-Audience Guardrail prior to queueing outbound delivery.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bd34bd68-ad87-451b-9d97-93b8e22071f5' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'InitiatedByAgentRunID')) BEGIN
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
            'bd34bd68-ad87-451b-9d97-93b8e22071f5',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'InitiatedByAgentRunID',
            'Initiated By Agent Run ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9b38d0f-7e94-492b-b51f-bcbf75060de3' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ActionExecutionLogID')) BEGIN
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
            'b9b38d0f-7e94-492b-b51f-bcbf75060de3',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ActionExecutionLogID',
            'Action Execution Log ID',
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
            '3E248F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '71fffc1d-0b80-42b0-b669-67161d14f4f4' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ApprovalRequestID')) BEGIN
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
            '71fffc1d-0b80-42b0-b669-67161d14f4f4',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ApprovalRequestID',
            'Approval Request ID',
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
            'F3C49FE2-B5D9-40D4-8562-6596261772A0',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9174662-9d4d-4042-9a73-3e53dcc20a12' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'GovernanceDecisionJSON')) BEGIN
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
            'b9174662-9d4d-4042-9a73-3e53dcc20a12',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'GovernanceDecisionJSON',
            'Governance Decision JSON',
            'Immutable JSON snapshot of the resolved 3-tier monotonic governance policy decision recorded at draft/send time.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7630c366-0451-4303-b7ab-14752d2e9c9d' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'MetadataJSON')) BEGIN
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
            '7630c366-0451-4303-b7ab-14752d2e9c9d',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'MetadataJSON',
            'Metadata JSON',
            'Provider-specific structured metadata JSON (e.g., calendar start/end/RSVP, Slack channel/ts, Teams chat ID, quoted history snippet).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e94af39b-3556-4dc0-a50f-ff2966d1a1e6' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = '__mj_CreatedAt')) BEGIN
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
            'e94af39b-3556-4dc0-a50f-ff2966d1a1e6',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9471c428-b07d-47d3-9b78-8056f15f3ba6' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '9471c428-b07d-47d3-9b78-8056f15f3ba6',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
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


/* SQL text to sync entity unique keys (15 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('4bd546e8-ba7b-45a0-aeee-d7b5174dfb69', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UQ_InboxGovernancePolicy_ActiveOrg', 'ScopeLevel', '([ScopeLevel]=N''Organization'' AND [IsActive]=(1))');

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('066758ba-a34a-4794-a26f-aefad81e4928', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UQ_InboxGovernancePolicy_ActiveUser', 'UserID', '([ScopeLevel]=N''User'' AND [UserID] IS NOT NULL AND [IsActive]=(1))');

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('1a76e535-ef3c-471c-97ea-6cd4c2493263', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'UQ_InboxPromotionSink_DriverClass', 'DriverClass', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('6079458c-bfc8-4e9a-8b92-07960e0fd151', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'UQ_InboxPromotionSink_Name', 'Name', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('af8e45fc-0c83-455e-b01c-b6c13f38a8cd', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'UQ_InboxAgentExtension_DriverClass', 'DriverClass', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('8724bdef-3042-40ab-9a74-397c7e93b7eb', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'UQ_InboxAgentExtension_Name', 'Name', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('5e647361-2d13-40e8-9b1c-9a69db977a5e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'UQ_InboxThread_Account_ProviderThread', 'AccountID,ProviderThreadID', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('eb595235-f785-4315-a4f3-fafa4d7f9668', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'UQ_InboxEntityResolver_DriverClass', 'DriverClass', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d3a0a2ca-8762-4a23-973b-b0ba56511129', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'UQ_InboxEntityResolver_Name', 'Name', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('c05828e5-5469-4863-bd00-409fd70bf081', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UQ_InboxChannelType_DriverClass', 'DriverClass', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a8e16cda-3047-4fa5-ab24-01d39d176905', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UQ_InboxChannelType_Name', 'Name', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('851c48b5-5ea3-4639-8775-1738ab0cd4fd', '70907986-0493-4DF3-BB58-F475214FABE3', 'UQ_InboxMessage_Account_ProviderMessage', 'AccountID,ProviderMessageID', NULL);

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('8ab8d55e-45fa-48c9-adba-c47fac4cdf00', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'UQ_InboxAccount_ConnectedAccount_ChannelType', 'UserConnectedAccountID,ChannelTypeID', '([UserConnectedAccountID] IS NOT NULL)');

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('1afa3be3-75c0-40eb-bbaa-40b1c7368c29', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'UQ_InboxCategory_OrgName', 'Name', '([OwnerUserID] IS NULL)');

INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('6f7d451c-16b2-4d38-b1e2-f17eafe4f9ce', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'UQ_InboxCategory_UserName', 'OwnerUserID,Name', '([OwnerUserID] IS NOT NULL)');


/* SQL text to sync entity indexes (168 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ac821ec3-b626-446d-ac76-f749b3bf8359', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IX_InboxGovernancePolicy_Scope_Active', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IX_InboxGovernancePolicy_Scope_Active');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '178d040e-6b83-45da-a802-c3a3660fed23', ei.[ID], 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IX_InboxGovernancePolicy_Scope_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'da5c6cae-9a65-4963-89c3-5254f250446f', ei.[ID], '15DE9038-5C80-41A2-AB43-307E7A2A5DC4', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IX_InboxGovernancePolicy_Scope_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '78c35063-9c1e-4ea2-8b65-2c4d69fd3ac5', ei.[ID], '9FDE2988-BAF0-4BE0-9662-9C1A1BFC6A92', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IX_InboxGovernancePolicy_Scope_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cdfe5624-a842-4e82-9d26-9f94d03dcfc3', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'PK_InboxGovernancePolicy', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'PK_InboxGovernancePolicy');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cfc2d6ef-3fbb-44b5-9b0b-1995ce723b1c', ei.[ID], 'A65B865C-4932-41F2-AD19-31C92F8FB295', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'PK_InboxGovernancePolicy' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4012d35c-2593-4546-aaa6-53b726d5b1c6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UQ_InboxGovernancePolicy_ActiveOrg', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([ScopeLevel]=N''Organization'' AND [IsActive]=(1))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'UQ_InboxGovernancePolicy_ActiveOrg');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '086471f5-611b-4846-adb2-b56d27200ce3', ei.[ID], 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'UQ_InboxGovernancePolicy_ActiveOrg' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ade7b8d5-5713-452a-b879-380a818f01b6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UQ_InboxGovernancePolicy_ActiveUser', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([ScopeLevel]=N''User'' AND [UserID] IS NOT NULL AND [IsActive]=(1))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'UQ_InboxGovernancePolicy_ActiveUser');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '29daabad-4112-4c82-b82f-6818526a218e', ei.[ID], 'B1F3CB4D-935F-4C5F-8CA5-596A79A02578', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'UQ_InboxGovernancePolicy_ActiveUser' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a7ac0b7b-35b9-448a-957a-c20759466749', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'PK_InboxPromotionSink', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND existing.[Name] = 'PK_InboxPromotionSink');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '325defbb-0c0b-4f7c-9d58-106364257cc2', ei.[ID], '034E7296-F1BA-4C69-ADFB-6A99AADE6660', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND ei.[Name] = 'PK_InboxPromotionSink' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f8498a98-fdf4-4a72-bda1-d9a1f25d23ff', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'UQ_InboxPromotionSink_DriverClass', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND existing.[Name] = 'UQ_InboxPromotionSink_DriverClass');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e374a0e5-7911-4190-93ad-48cc6ceb05d1', ei.[ID], '3AC644C2-0297-4F24-B147-171EF531AC41', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND ei.[Name] = 'UQ_InboxPromotionSink_DriverClass' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'fd6a0af0-d6c4-4c72-85a5-f037821dc7f0', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'UQ_InboxPromotionSink_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND existing.[Name] = 'UQ_InboxPromotionSink_Name');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '251be3bc-5d75-4abe-9407-00c74a842eda', ei.[ID], '808EE7AA-BE76-4336-BF28-509F5ED6785E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND ei.[Name] = 'UQ_InboxPromotionSink_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8fdbb438-745a-4dc5-8317-b9474898bb58', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'PK_InboxAgentExtension', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND existing.[Name] = 'PK_InboxAgentExtension');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '52e87b82-67c6-4715-9e79-428ea0499ebd', ei.[ID], '9BF0A020-5CAF-4A1C-8EA9-D92B3A7C6A2B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND ei.[Name] = 'PK_InboxAgentExtension' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '74abc73d-7994-4ccb-b6cd-2dca6e394817', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'UQ_InboxAgentExtension_DriverClass', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND existing.[Name] = 'UQ_InboxAgentExtension_DriverClass');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b0fa4995-2647-4d2a-a50c-2a8ddc3d60d9', ei.[ID], '7FB1D672-D607-4BDC-96DA-924F457CC079', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND ei.[Name] = 'UQ_InboxAgentExtension_DriverClass' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '13e7f714-09fc-4674-a34a-afb76207a8e1', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'UQ_InboxAgentExtension_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND existing.[Name] = 'UQ_InboxAgentExtension_Name');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9ac95ba9-e1c3-42b2-80c9-c910bccceb55', ei.[ID], 'D72B249B-54E6-4910-88E6-2AC91EF01350', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND ei.[Name] = 'UQ_InboxAgentExtension_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd5bfb951-1c83-41ab-ba5f-4110abd7e124', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'IX_InboxThread_OwnerUser_Status_LastMessageAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([DeletionState]=N''Active'')', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'IX_InboxThread_OwnerUser_Status_LastMessageAt');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9cf1ca1b-8b6c-4940-8516-1178acf6dda3', ei.[ID], 'B2BF4F4F-C59A-4049-8075-804FD8B6D8B6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IX_InboxThread_OwnerUser_Status_LastMessageAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0fde61bd-3ecc-46a0-941c-c286e7cbfb1a', ei.[ID], '3FCBF403-3C93-4E11-892E-4A55D601D9FF', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IX_InboxThread_OwnerUser_Status_LastMessageAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '84c19a92-3482-422d-85bc-959e8550002d', ei.[ID], 'A2CABBB5-4DBA-4E62-89EC-8C5D17204706', NULL, 3, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IX_InboxThread_OwnerUser_Status_LastMessageAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '845476d0-9f3e-44e4-950a-7d3dbe787318', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'PK_InboxThread', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'PK_InboxThread');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '38aa063a-62bd-429a-ad39-24034608897a', ei.[ID], '2BAD81BC-5513-4EF7-969D-890993660244', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'PK_InboxThread' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4286b2c9-762f-4bff-8090-b76d32687c47', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'UQ_InboxThread_Account_ProviderThread', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'UQ_InboxThread_Account_ProviderThread');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd21802fd-4ebb-48ad-b466-64dc3e468fc3', ei.[ID], 'AF050841-99D9-417B-8369-0C0E9D88F98A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'UQ_InboxThread_Account_ProviderThread' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f2060578-36a5-4342-9c95-3804ec6c5f2d', ei.[ID], 'BE678764-D5A7-4BDB-99D2-D6715C6E6EE4', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'UQ_InboxThread_Account_ProviderThread' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ca01d6ef-dc16-439a-9fd3-f65270c4b91d', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'PK_InboxEntityResolver', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND existing.[Name] = 'PK_InboxEntityResolver');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '41d28f12-939e-4e19-8560-03187d92d9a1', ei.[ID], '22DD48A0-42CF-453A-AE20-2BDDDF53BEF9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND ei.[Name] = 'PK_InboxEntityResolver' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e273d943-8710-4741-82dd-8a62a29e5490', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'UQ_InboxEntityResolver_DriverClass', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND existing.[Name] = 'UQ_InboxEntityResolver_DriverClass');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cf2d86c0-cb5d-4afe-a73a-52989c4c1757', ei.[ID], 'E13B17F8-3A5F-43B8-BDD2-6EA69DB488E2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND ei.[Name] = 'UQ_InboxEntityResolver_DriverClass' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c53c90e7-9caa-463d-a571-45d2efa4df5a', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'UQ_InboxEntityResolver_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND existing.[Name] = 'UQ_InboxEntityResolver_Name');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cafffa29-9b9e-4d19-89c9-c0c9faab4645', ei.[ID], 'C8C18741-A91F-4E76-BAF8-F2E39F1C7B74', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND ei.[Name] = 'UQ_InboxEntityResolver_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '261e4086-945f-41d3-ac68-fccd07c8d917', '6F39480F-4906-4558-941F-29F431B3BA3E', 'PK_InboxChannelType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND existing.[Name] = 'PK_InboxChannelType');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c405dfaf-d299-4277-9dca-df0fcaa54da8', ei.[ID], '7F21F7E8-7FF8-4665-9C6E-94CA4EA8AB70', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND ei.[Name] = 'PK_InboxChannelType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bcda7be6-0cc2-40bf-9715-6b850e825caa', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UQ_InboxChannelType_DriverClass', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND existing.[Name] = 'UQ_InboxChannelType_DriverClass');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b958bede-efe4-4e28-b696-fa3b1f6f8b27', ei.[ID], 'CDF90ACC-1993-407F-A98B-99BEA35E43A0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND ei.[Name] = 'UQ_InboxChannelType_DriverClass' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cd6a5276-d0e3-46e1-b2b0-77f12ee42193', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UQ_InboxChannelType_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND existing.[Name] = 'UQ_InboxChannelType_Name');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f4c29318-5b61-45e2-b99d-33b4de1a2bad', ei.[ID], '4392E7E0-001D-42D4-B7F7-41ABBBAB996A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND ei.[Name] = 'UQ_InboxChannelType_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '293cb58d-4188-4eed-b495-d0ea646c5713', '70907986-0493-4DF3-BB58-F475214FABE3', 'IX_InboxMessage_OutboxState_SendsAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([OutboxState]=N''Queued Undo'')', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IX_InboxMessage_OutboxState_SendsAt');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '896d799d-779d-4c07-9263-c03d8d93f102', ei.[ID], 'AE136949-A22A-470E-92F5-1F2DBD048417', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IX_InboxMessage_OutboxState_SendsAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '71a047f9-d61a-44d5-a066-fe415e53dc3c', ei.[ID], 'E7D30941-B1E4-4CBA-86B3-837218DBEF0C', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IX_InboxMessage_OutboxState_SendsAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9f01b421-c24e-4fd0-b5e2-af6b730135c5', '70907986-0493-4DF3-BB58-F475214FABE3', 'IX_InboxMessage_ThreadID_ReceivedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IX_InboxMessage_ThreadID_ReceivedAt');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a07be958-3285-462e-b86b-af77f403d23f', ei.[ID], 'FEB72978-B934-438E-A9AB-AF76C8528E31', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IX_InboxMessage_ThreadID_ReceivedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2fccc657-d41c-48a0-86de-c7e252b59ec8', ei.[ID], '1E23E52F-6ABE-439A-854A-67551086466C', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IX_InboxMessage_ThreadID_ReceivedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bef468c1-7889-4ec3-bb0d-513388888e80', '70907986-0493-4DF3-BB58-F475214FABE3', 'PK_InboxMessage', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'PK_InboxMessage');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ef185b2d-7900-46e4-af43-b16ce28068e6', ei.[ID], '4316E68D-8F92-42B2-9238-B4BE2EB1D87B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'PK_InboxMessage' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '3c5b9f36-f311-4d0c-abde-2a589acf445e', '70907986-0493-4DF3-BB58-F475214FABE3', 'UQ_InboxMessage_Account_ProviderMessage', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'UQ_InboxMessage_Account_ProviderMessage');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9dc8e050-3022-47b4-b929-940d20c53f94', ei.[ID], 'EF505017-4447-4CCC-B6E5-0F7C96014DED', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'UQ_InboxMessage_Account_ProviderMessage' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '533d9c43-8ccd-4ae4-a983-5f4b9b854dc3', ei.[ID], 'FC9921FD-76D2-41E0-974E-5967F3009FAC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'UQ_InboxMessage_Account_ProviderMessage' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2edee0f2-dcc9-4cb3-8552-02842043828b', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IX_InboxAccount_OwnerUserID_IsActive', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([OwnerUserID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IX_InboxAccount_OwnerUserID_IsActive');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '76d47e07-d5f0-487a-a240-86a9191ae8a6', ei.[ID], '98F01A22-A782-47CB-8D13-BB81BC8910AA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IX_InboxAccount_OwnerUserID_IsActive' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '910e1fa1-6b8c-435b-bda4-590125cf791e', ei.[ID], 'BE6E032B-C83D-4548-8D32-09059F06EED0', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IX_InboxAccount_OwnerUserID_IsActive' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ccbfd73b-6411-4f90-ab5c-1a49ede57448', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'PK_InboxAccount', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'PK_InboxAccount');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '34185f70-81b7-4328-aba3-0f3077e2a3c9', ei.[ID], 'A1E27426-944B-40EA-B565-31D8BA9E51A5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'PK_InboxAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0e6c64c9-b3f6-4a5b-972a-854e91c6dffe', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'UQ_InboxAccount_ConnectedAccount_ChannelType', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([UserConnectedAccountID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'UQ_InboxAccount_ConnectedAccount_ChannelType');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9537eea9-0238-4eca-8f86-a2fc7bbebaab', ei.[ID], '6FF1B96C-CD74-4CDE-8CA3-911EEA60F1F2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'UQ_InboxAccount_ConnectedAccount_ChannelType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cb46ec36-055c-43d7-9dee-8eb915a2acd8', ei.[ID], '9294FB10-C737-4870-8502-7A5690CB29AD', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'UQ_InboxAccount_ConnectedAccount_ChannelType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cd5c5307-b765-442e-92e0-fcf264d79351', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'PK_InboxCategory', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND existing.[Name] = 'PK_InboxCategory');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9286db9b-074d-4885-8047-b95c383c4146', ei.[ID], 'FBAE8814-7CD4-41F6-86DC-246D8D900A87', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'PK_InboxCategory' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'df44c6fe-d2bd-4099-a0dc-fd82981c39cc', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'UQ_InboxCategory_OrgName', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([OwnerUserID] IS NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND existing.[Name] = 'UQ_InboxCategory_OrgName');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5e8017a3-98ba-4392-9c03-0e9a1ea9ffe9', ei.[ID], 'EE98B971-93E0-4C68-9E7B-D72E773FF713', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'UQ_InboxCategory_OrgName' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'aed7da85-efc4-43d2-ae1e-502be72bddee', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'UQ_InboxCategory_UserName', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([OwnerUserID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND existing.[Name] = 'UQ_InboxCategory_UserName');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ee5d1c14-79b2-44b8-94d9-a28d1bfe2a8a', ei.[ID], '6D65DCB5-0FD8-485C-8DF4-CAB30B8719B9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'UQ_InboxCategory_UserName' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd3aba4fb-f5e7-44f3-a292-75731d58cb08', ei.[ID], 'EE98B971-93E0-4C68-9E7B-D72E773FF713', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'UQ_InboxCategory_UserName' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0ce1e1f4-6e7f-4fad-b9fb-f168ca5369c8', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', 'IX_InboxRule_Scope_Owner_Priority', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([IsActive]=(1))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND existing.[Name] = 'IX_InboxRule_Scope_Owner_Priority');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '537ae4da-e809-449e-b2d7-6a8f813053b1', ei.[ID], '484B364A-B71E-40A3-BBE7-2D061C51C7B3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND ei.[Name] = 'IX_InboxRule_Scope_Owner_Priority' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd4737f4c-c4ed-47ba-a497-ffe7eed8017a', ei.[ID], '2606D26A-D9BC-49EE-80D0-A34D3A226770', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND ei.[Name] = 'IX_InboxRule_Scope_Owner_Priority' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9c9bbd8b-36fa-4aae-b9d4-0d4d47d3c9d7', ei.[ID], '92475603-337A-468E-A060-33C96EEEE1C7', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND ei.[Name] = 'IX_InboxRule_Scope_Owner_Priority' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5e6ad37c-3d18-4949-b9e0-46a91e3d699e', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', 'PK_InboxRule', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND existing.[Name] = 'PK_InboxRule');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ba9966ec-a086-4f3e-a924-466f14d9bcab', ei.[ID], 'D08ABBAA-4074-4B29-A114-F7E05C1C8AB7', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND ei.[Name] = 'PK_InboxRule' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '84c75428-b58d-460c-b653-04689b86ceb3', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IX_InboxEntityLink_TargetEntity_Record_Kind', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IX_InboxEntityLink_TargetEntity_Record_Kind');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2fe6c3f2-1bbd-44c6-b0d2-5138aef9f9fd', ei.[ID], '87A7E36B-C79F-42FE-9FF0-6BB2D8FACB9F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IX_InboxEntityLink_TargetEntity_Record_Kind' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd399d5b4-b54c-4c7e-8ef3-a78fed832378', ei.[ID], 'B6239EAC-5DAD-48D3-9868-052AC05D2510', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IX_InboxEntityLink_TargetEntity_Record_Kind' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '411fab18-102c-41c0-98dd-6c90b0a80d92', ei.[ID], 'E50E3D3D-5D51-45C1-916E-E1F978D24D75', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IX_InboxEntityLink_TargetEntity_Record_Kind' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8a870c52-872f-4d5d-9a14-8812e470adce', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IX_InboxEntityLink_Thread_ResolvedForUser', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IX_InboxEntityLink_Thread_ResolvedForUser');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '04a3fb02-99bb-4efc-b7ee-4cf321610234', ei.[ID], '84F886E2-34C5-4902-B0C7-E0EAFA15EEBA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IX_InboxEntityLink_Thread_ResolvedForUser' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1309a7a5-6f53-4ae3-bc94-fa1d65ec610c', ei.[ID], '46FCAD68-4C6A-4239-95A2-5B78598505E4', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IX_InboxEntityLink_Thread_ResolvedForUser' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd11bf2a5-91bd-4a9d-afee-bdceaf40ba44', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'PK_InboxEntityLink', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'PK_InboxEntityLink');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4ab2a538-e86f-4fd7-9a0f-e472c8c21989', ei.[ID], '33CC92D5-AEDE-4EB4-828B-14DB813F83D5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'PK_InboxEntityLink' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


/* SQL text to sync 4 entity field value row(s) for entity field ID 95DCE02F-BA94-4CEC-96F9-6DACF3183F41 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d363f9b9-597c-489b-a003-bb785903792c', '95DCE02F-BA94-4CEC-96F9-6DACF3183F41', 1, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fc44931f-fb96-4c08-b5b2-e21fd22eb992', '95DCE02F-BA94-4CEC-96F9-6DACF3183F41', 2, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9990276e-f5b7-4111-9ec4-3570e154affe', '95DCE02F-BA94-4CEC-96F9-6DACF3183F41', 3, 'Normal', 'Normal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8f72be3d-ed40-4c81-a3ee-37c66a898da8', '95DCE02F-BA94-4CEC-96F9-6DACF3183F41', 4, 'Urgent', 'Urgent', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 95DCE02F-BA94-4CEC-96F9-6DACF3183F41 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='95DCE02F-BA94-4CEC-96F9-6DACF3183F41';


/* SQL text to sync 3 entity field value row(s) for entity field ID 77C6DC3D-251B-47F4-B5AE-05E59148C82E */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5c9a914e-95e4-4dad-a8d9-fdc570f5c0d3', '77C6DC3D-251B-47F4-B5AE-05E59148C82E', 1, 'None', 'None', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ab1172d0-14b0-4d02-8977-71233b9ddbcb', '77C6DC3D-251B-47F4-B5AE-05E59148C82E', 2, 'Private Link', 'Private Link', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9c52db1e-e163-472d-90c0-4cfc83b1ba4c', '77C6DC3D-251B-47F4-B5AE-05E59148C82E', 3, 'Shared Snapshot', 'Shared Snapshot', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 77C6DC3D-251B-47F4-B5AE-05E59148C82E */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='77C6DC3D-251B-47F4-B5AE-05E59148C82E';


/* SQL text to sync 3 entity field value row(s) for entity field ID A4EA21F7-4E25-461E-85A2-50D93A7F713E */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('de33987a-be70-4689-a97e-4b8a823c7d36', 'A4EA21F7-4E25-461E-85A2-50D93A7F713E', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1ae1a1c7-0f8d-484e-8223-202c0492b186', 'A4EA21F7-4E25-461E-85A2-50D93A7F713E', 2, 'Hidden Pending Confirm', 'Hidden Pending Confirm', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c6a4456f-a77c-4fc1-864c-d39b6832d3d2', 'A4EA21F7-4E25-461E-85A2-50D93A7F713E', 3, 'Purged', 'Purged', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID A4EA21F7-4E25-461E-85A2-50D93A7F713E */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A4EA21F7-4E25-461E-85A2-50D93A7F713E';


/* SQL text to sync 4 entity field value row(s) for entity field ID 3FCBF403-3C93-4E11-892E-4A55D601D9FF */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8bf9a0c7-9fc0-4bc9-b86f-da907be35ea0', '3FCBF403-3C93-4E11-892E-4A55D601D9FF', 1, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ca261183-7ec0-4aac-8fb0-bfca96f208e0', '3FCBF403-3C93-4E11-892E-4A55D601D9FF', 2, 'Open', 'Open', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5a1ed946-4ef0-4e52-9fb7-73c6917f5463', '3FCBF403-3C93-4E11-892E-4A55D601D9FF', 3, 'Snoozed', 'Snoozed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('59c1b6a5-3e65-4a57-bbec-4d4e1c53cbe7', '3FCBF403-3C93-4E11-892E-4A55D601D9FF', 4, 'Trash', 'Trash', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 3FCBF403-3C93-4E11-892E-4A55D601D9FF */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3FCBF403-3C93-4E11-892E-4A55D601D9FF';


/* SQL text to sync 2 entity field value row(s) for entity field ID F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('27c2229c-c420-4842-a6bf-59ae60b747d8', 'F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40', 1, 'Inbound', 'Inbound', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3c2e6e37-58bf-49c4-9f58-dabd93b11c95', 'F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40', 2, 'Outbound', 'Outbound', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40';


/* SQL text to sync 5 entity field value row(s) for entity field ID 8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('098d0628-f157-45c8-96d1-309762b19b22', '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4', 1, 'Draft', 'Draft', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4ac23628-a525-4c7e-800a-d467ce12d4f0', '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4', 2, 'Forward', 'Forward', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('49a54c9e-0d74-446a-b6d0-2815f157d3ca', '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4', 3, 'Original', 'Original', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('784728b7-a0dc-459c-9122-555eb0a5d918', '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4', 4, 'Reply', 'Reply', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d3452290-e529-469a-a5f6-7b6a837b1b67', '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4', 5, 'Reply All', 'Reply All', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4';


/* SQL text to sync 5 entity field value row(s) for entity field ID 09DB84CF-5BD7-485B-B501-2E4E1DE74ACD */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('586fc146-3b63-4e7c-984f-2f2b2d537b31', '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD', 1, 'Agent Auto Send', 'Agent Auto Send', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('11aa8339-b62f-4d19-96ea-c894e993ee93', '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD', 2, 'Agent Draft Edited', 'Agent Draft Edited', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb6c621d-7676-4c1e-a27c-cfa57859aeb4', '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD', 3, 'Agent Draft Unedited', 'Agent Draft Unedited', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e7a816ea-ac36-4ad6-a8cb-1368e97e3851', '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD', 4, 'External Sender', 'External Sender', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f38fb8bf-1885-4f36-921c-9de991986c4a', '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD', 5, 'Human', 'Human', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 09DB84CF-5BD7-485B-B501-2E4E1DE74ACD */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='09DB84CF-5BD7-485B-B501-2E4E1DE74ACD';


/* SQL text to sync 10 entity field value row(s) for entity field ID 6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('282ad56f-d696-45a4-8903-2bfce7ca8d63', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 1, 'Calendar', 'Calendar', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('43c41247-40e8-4ebe-b886-7039eabcde8a', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 2, 'Collaboration', 'Collaboration', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b2385aaa-c99f-43a2-978e-d7945cee8a19', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 3, 'Community', 'Community', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('dab119a4-17ed-475a-9c42-62b015281b69', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 4, 'Email', 'Email', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('86711a04-190a-4f90-a727-fb67946f7830', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 5, 'Other', 'Other', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7c3be63c-6a02-4f0c-930a-76055df1aa3b', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 6, 'Portal', 'Portal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3133f682-233c-429f-8806-12e35a00c5ac', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 7, 'Shared Mailbox', 'Shared Mailbox', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a16dc420-85f1-42ed-9524-875f4b5444f4', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 8, 'Slack', 'Slack', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bcf03287-fbbd-4c26-a7f1-3bd7581e4543', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 9, 'Teams', 'Teams', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5a31a978-1ec8-4671-99a9-03fcfa780b87', '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233', 10, 'Ticket', 'Ticket', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233';


/* SQL text to sync 5 entity field value row(s) for entity field ID AE136949-A22A-470E-92F5-1F2DBD048417 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('353397a9-c27d-4c3e-bd44-b936fb1bef84', 'AE136949-A22A-470E-92F5-1F2DBD048417', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2dc2922a-9afe-43c5-ae1d-cc001fd830e6', 'AE136949-A22A-470E-92F5-1F2DBD048417', 2, 'None', 'None', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e7dfa35b-5d0f-4891-9664-114221b727bf', 'AE136949-A22A-470E-92F5-1F2DBD048417', 3, 'Pending Approval', 'Pending Approval', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3d401d01-0d40-4579-b6c9-4db9c7304606', 'AE136949-A22A-470E-92F5-1F2DBD048417', 4, 'Queued Undo', 'Queued Undo', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('00e74e20-8f78-4d74-a74c-0d94bf18347e', 'AE136949-A22A-470E-92F5-1F2DBD048417', 5, 'Sent', 'Sent', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID AE136949-A22A-470E-92F5-1F2DBD048417 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='AE136949-A22A-470E-92F5-1F2DBD048417';


/* SQL text to sync 3 entity field value row(s) for entity field ID E50E3D3D-5D51-45C1-916E-E1F978D24D75 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5b849c0e-06b1-4488-bea3-559abee0bae5', 'E50E3D3D-5D51-45C1-916E-E1F978D24D75', 1, 'Inline T0', 'Inline T0', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b8d66e0a-bf56-472a-a479-9fa8ff33bada', 'E50E3D3D-5D51-45C1-916E-E1F978D24D75', 2, 'Private Link', 'Private Link', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8394c1da-3362-47c3-8cb4-12ce804cfa28', 'E50E3D3D-5D51-45C1-916E-E1F978D24D75', 3, 'Shared Snapshot', 'Shared Snapshot', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID E50E3D3D-5D51-45C1-916E-E1F978D24D75 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='E50E3D3D-5D51-45C1-916E-E1F978D24D75';


/* SQL text to sync 5 entity field value row(s) for entity field ID D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7bcd3147-379d-4ece-a44e-5edc43c11923', 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7b023a0b-9c42-4e5a-97ea-e8aaaa933eb3', 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582', 2, 'Confirmed', 'Confirmed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('83159e6a-e3a1-4990-a257-42ab54595e82', 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582', 3, 'Corrected', 'Corrected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('30e8cc1c-ea20-419f-94ba-410c53343b6c', 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582', 4, 'Dismissed', 'Dismissed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('51bd7ff1-2651-47f9-9b35-c1a389d4a78f', 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582', 5, 'Retracted', 'Retracted', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582';


/* SQL text to sync 3 entity field value row(s) for entity field ID 484B364A-B71E-40A3-BBE7-2D061C51C7B3 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d350a050-29a4-4589-abb2-3ca08fe1071e', '484B364A-B71E-40A3-BBE7-2D061C51C7B3', 1, 'Org Default', 'Org Default', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eeeee8b3-b66f-4052-88b5-028d791a42d6', '484B364A-B71E-40A3-BBE7-2D061C51C7B3', 2, 'Org Lock', 'Org Lock', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c3976b3c-514b-4c4b-9e22-951efa1e90ac', '484B364A-B71E-40A3-BBE7-2D061C51C7B3', 3, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 484B364A-B71E-40A3-BBE7-2D061C51C7B3 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='484B364A-B71E-40A3-BBE7-2D061C51C7B3';


/* SQL text to sync 3 entity field value row(s) for entity field ID C34BB1CE-88C5-412E-92CD-A10745AA429C */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fe06051e-f322-4b86-97d9-925176dbe709', 'C34BB1CE-88C5-412E-92CD-A10745AA429C', 1, 'Custom', 'Custom', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('10375aaa-640a-4e94-a12b-0d47e1738406', 'C34BB1CE-88C5-412E-92CD-A10745AA429C', 2, 'First Party', 'First Party', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aa30eec6-c660-4f36-817f-9890f32e4f49', 'C34BB1CE-88C5-412E-92CD-A10745AA429C', 3, 'Open App', 'Open App', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID C34BB1CE-88C5-412E-92CD-A10745AA429C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C34BB1CE-88C5-412E-92CD-A10745AA429C';


/* SQL text to sync 6 entity field value row(s) for entity field ID 426AC88B-C51A-40DF-B815-FEA2521DB0BE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5b71b335-4642-48a8-af05-337d6dd1126d', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 1, 'Custom', 'Custom', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e5ae5404-c6b2-4ad1-bd43-f86679eefb79', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 2, 'Local Fixture', 'Local Fixture', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('966b9be5-368c-45c0-844a-8edee7a489fe', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 3, 'Native MJ Auth', 'Native MJ Auth', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6ae73af7-a975-4bd8-915e-660a7e2bbd2c', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 4, 'OAuth Delegated', 'OAuth Delegated', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('dc933506-73bc-4b9a-9ef7-e2e1a13e3e5b', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 5, 'OAuth Org Scoped', 'OAuth Org Scoped', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2e7fc845-f1e8-424b-a198-353fb597a98a', '426AC88B-C51A-40DF-B815-FEA2521DB0BE', 6, 'Socket App Token', 'Socket App Token', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 426AC88B-C51A-40DF-B815-FEA2521DB0BE */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='426AC88B-C51A-40DF-B815-FEA2521DB0BE';


/* SQL text to sync 4 entity field value row(s) for entity field ID C800F04E-23C5-481E-8BAA-A2DC8E31980B */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2f847d1c-4a6d-4c7c-b313-b9aef9e116c8', 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', 1, 'Department', 'Department', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('94733723-c21d-49d5-a37c-782783977882', 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', 2, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d5729014-a81b-42e2-94c4-5ef752e932f1', 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', 3, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ec6553b9-f6ee-48ed-88f7-910c7ac711ca', 'C800F04E-23C5-481E-8BAA-A2DC8E31980B', 4, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID C800F04E-23C5-481E-8BAA-A2DC8E31980B */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C800F04E-23C5-481E-8BAA-A2DC8E31980B';


/* SQL text to sync 3 entity field value row(s) for entity field ID 105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('889492d0-3673-44ff-8605-47297ff0e5a1', '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B', 1, 'Native Virtual', 'Native Virtual', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4e466735-c5d8-4090-9176-01e205c73255', '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B', 2, 'Org Shared', 'Org Shared', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1aea3100-51a0-4508-9612-0c2d6b92c624', '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B', 3, 'Personal', 'Personal', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID 105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B';


/* SQL text to sync 4 entity field value row(s) for entity field ID D11BB272-6E86-4E05-9292-9D90343EEACC */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('87551781-23cd-48b8-9824-056d4b5b94dc', 'D11BB272-6E86-4E05-9292-9D90343EEACC', 1, 'Disconnected', 'Disconnected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('179842a4-8035-4619-a74e-dcf66527c85c', 'D11BB272-6E86-4E05-9292-9D90343EEACC', 2, 'Healthy', 'Healthy', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e4231d3a-4a90-49aa-9ef9-921e8b97560b', 'D11BB272-6E86-4E05-9292-9D90343EEACC', 3, 'Reauth Required', 'Reauth Required', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ba81fb59-6d2b-461a-bca3-321361e6fb80', 'D11BB272-6E86-4E05-9292-9D90343EEACC', 4, 'Throttled', 'Throttled', 'Check', GETUTCDATE(), GETUTCDATE());


/* SQL text to update ValueListType for entity field ID D11BB272-6E86-4E05-9292-9D90343EEACC */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='D11BB272-6E86-4E05-9292-9D90343EEACC';


/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Inbox Messages (One To Many via InitiatedByAgentRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '965f499a-ee73-4632-8574-6576c2bf4725' OR ([EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'InitiatedByAgentRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('965f499a-ee73-4632-8574-6576c2bf4725', '5190AF93-4C39-4429-BDAA-0AEB492A0256', '70907986-0493-4DF3-BB58-F475214FABE3', 'InitiatedByAgentRunID', 'One To Many', 1, 1, 25, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: AI Agents -> MJ: Inbox Agent Extensions (One To Many via AIAgentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'cfe6c0f9-9023-4526-ad80-b48c1361d562' OR ([EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND [RelatedEntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND [RelatedEntityJoinField] = 'AIAgentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('cfe6c0f9-9023-4526-ad80-b48c1361d562', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'AIAgentID', 'One To Many', 1, 1, 54, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Entity Resolvers -> MJ: Inbox Entity Links (One To Many via ResolverID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'bf8088d4-f92b-420d-ad39-5cfac490d0c1' OR ([EntityID] = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'ResolverID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('bf8088d4-f92b-420d-ad39-5cfac490d0c1', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ResolverID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Channel Types -> MJ: Inbox Accounts (One To Many via ChannelTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2cc576a2-30b5-4da8-b6c6-726880b3741c' OR ([EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND [RelatedEntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityJoinField] = 'ChannelTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2cc576a2-30b5-4da8-b6c6-726880b3741c', '6F39480F-4906-4558-941F-29F431B3BA3E', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'ChannelTypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Threads -> MJ: Inbox Entity Links (One To Many via ThreadID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '82757955-fe2d-42fb-9178-8c7c058ec285' OR ([EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'ThreadID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('82757955-fe2d-42fb-9178-8c7c058ec285', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ThreadID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Threads -> MJ: Inbox Messages (One To Many via ThreadID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'bb7f91dd-54ad-4e8b-84ac-25168513c60d' OR ([EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'ThreadID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('bb7f91dd-54ad-4e8b-84ac-25168513c60d', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', '70907986-0493-4DF3-BB58-F475214FABE3', 'ThreadID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Promotion Sinks -> MJ: Inbox Entity Links (One To Many via PromotionSinkID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ee912788-ecb9-46e1-b701-86ff0f76ae33' OR ([EntityID] = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'PromotionSinkID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ee912788-ecb9-46e1-b701-86ff0f76ae33', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'PromotionSinkID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: User Connected Account Types -> MJ: Inbox Channel Types (One To Many via UserConnectedAccountTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a3f6c935-6a11-4dfd-b850-0eee374fdbc0' OR ([EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND [RelatedEntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND [RelatedEntityJoinField] = 'UserConnectedAccountTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a3f6c935-6a11-4dfd-b850-0eee374fdbc0', 'D549132E-82B8-4062-96F3-50064713610A', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UserConnectedAccountTypeID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: AI Prompts -> MJ: Inbox Governance Policies (One To Many via DefaultTriagePromptID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '28b5b1b5-439b-48dc-84dc-9a3364d7c5e5' OR ([EntityID] = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND [RelatedEntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND [RelatedEntityJoinField] = 'DefaultTriagePromptID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('28b5b1b5-439b-48dc-84dc-9a3364d7c5e5', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultTriagePromptID', 'One To Many', 1, 1, 29, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: AI Prompts -> MJ: Inbox Governance Policies (One To Many via DefaultDraftPromptID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c1af174d-229d-46e6-bb4e-04a32090293f' OR ([EntityID] = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND [RelatedEntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND [RelatedEntityJoinField] = 'DefaultDraftPromptID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c1af174d-229d-46e6-bb4e-04a32090293f', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultDraftPromptID', 'One To Many', 1, 1, 30, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: AI Prompts -> MJ: Inbox Governance Policies (One To Many via DefaultEntityLinkPromptID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '864c4a79-9ddc-4720-9999-17db260a6e89' OR ([EntityID] = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND [RelatedEntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND [RelatedEntityJoinField] = 'DefaultEntityLinkPromptID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('864c4a79-9ddc-4720-9999-17db260a6e89', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultEntityLinkPromptID', 'One To Many', 1, 1, 31, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Roles -> MJ: Inbox Governance Policies (One To Many via RoleID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '056c6b04-0f80-4783-98fd-ba470e047737' OR ([EntityID] = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND [RelatedEntityJoinField] = 'RoleID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('056c6b04-0f80-4783-98fd-ba470e047737', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'RoleID', 'One To Many', 1, 1, 24, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Entities -> MJ: Inbox Entity Links (One To Many via TargetEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '91e67ed5-3f82-438b-b18c-d69861f28b44' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'TargetEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('91e67ed5-3f82-438b-b18c-d69861f28b44', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'TargetEntityID', 'One To Many', 1, 1, 138, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: Inbox Threads (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '15980264-ed40-4c4c-b358-1a77111b3420' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('15980264-ed40-4c4c-b358-1a77111b3420', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'OwnerUserID', 'One To Many', 1, 1, 182, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: Users -> MJ: Inbox Threads (One To Many via AssignedUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f93543d1-757b-4101-b8a5-7f97b0342043' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityJoinField] = 'AssignedUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f93543d1-757b-4101-b8a5-7f97b0342043', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'AssignedUserID', 'One To Many', 1, 1, 183, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: Inbox Categories (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '5b76ba7a-12f4-4915-b45b-110bbc021536' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('5b76ba7a-12f4-4915-b45b-110bbc021536', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'OwnerUserID', 'One To Many', 1, 1, 184, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: Users -> MJ: Inbox Entity Links (One To Many via ResolvedForUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '30de524a-6452-43cc-9a68-1a09fd7e8b87' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'ResolvedForUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('30de524a-6452-43cc-9a68-1a09fd7e8b87', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ResolvedForUserID', 'One To Many', 1, 1, 185, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: Inbox Accounts (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'bc60c581-bb39-4d1b-b156-104a57a6c879' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('bc60c581-bb39-4d1b-b156-104a57a6c879', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'OwnerUserID', 'One To Many', 1, 1, 186, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: Inbox Rules (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0efbacbc-79be-4a31-a306-a16d2a5ec011' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0efbacbc-79be-4a31-a306-a16d2a5ec011', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', 'OwnerUserID', 'One To Many', 1, 1, 187, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Users -> MJ: Inbox Governance Policies (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '9545e253-18fa-4b92-9f58-5edf7752d6a7' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('9545e253-18fa-4b92-9f58-5edf7752d6a7', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UserID', 'One To Many', 1, 1, 188, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: Users -> MJ: Inbox Messages (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '123c05d2-bdc8-47f0-a81f-b0199087a4d3' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('123c05d2-bdc8-47f0-a81f-b0199087a4d3', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '70907986-0493-4DF3-BB58-F475214FABE3', 'OwnerUserID', 'One To Many', 1, 1, 189, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Action Execution Logs -> MJ: Inbox Messages (One To Many via ActionExecutionLogID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1bd92953-2063-4543-8392-1a0c552a2417' OR ([EntityID] = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'ActionExecutionLogID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1bd92953-2063-4543-8392-1a0c552a2417', '3E248F34-2837-EF11-86D4-6045BDEE16E6', '70907986-0493-4DF3-BB58-F475214FABE3', 'ActionExecutionLogID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Categories -> MJ: Inbox Threads (One To Many via TriageCategoryID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '376029b6-5301-49af-a97a-929cc64cfdd0' OR ([EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND [RelatedEntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityJoinField] = 'TriageCategoryID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('376029b6-5301-49af-a97a-929cc64cfdd0', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'TriageCategoryID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: Inbox Categories -> MJ: Inbox Categories (One To Many via ParentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '75ea7127-e94b-4199-82d3-97811e6f4984' OR ([EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND [RelatedEntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND [RelatedEntityJoinField] = 'ParentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('75ea7127-e94b-4199-82d3-97811e6f4984', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'ParentID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: AI Agent Requests -> MJ: Inbox Messages (One To Many via ApprovalRequestID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4ec7d1ed-6983-4923-9110-fd582c3e03ca' OR ([EntityID] = 'F3C49FE2-B5D9-40D4-8562-6596261772A0' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'ApprovalRequestID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4ec7d1ed-6983-4923-9110-fd582c3e03ca', 'F3C49FE2-B5D9-40D4-8562-6596261772A0', '70907986-0493-4DF3-BB58-F475214FABE3', 'ApprovalRequestID', 'One To Many', 1, 1, 5, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Accounts -> MJ: Inbox Threads (One To Many via AccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4a5c784f-3d09-4daf-8c6c-8c4377bf6cc4' OR ([EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityJoinField] = 'AccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4a5c784f-3d09-4daf-8c6c-8c4377bf6cc4', '732C52C9-E214-4011-9292-83C0BFBEB87D', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'AccountID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    

/* Create Entity Relationship: MJ: Inbox Accounts -> MJ: Inbox Messages (One To Many via AccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '50c3f54d-1202-4d0e-a6b1-44551b20bf07' OR ([EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityJoinField] = 'AccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('50c3f54d-1202-4d0e-a6b1-44551b20bf07', '732C52C9-E214-4011-9292-83C0BFBEB87D', '70907986-0493-4DF3-BB58-F475214FABE3', 'AccountID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Credentials -> MJ: Inbox Accounts (One To Many via CredentialID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c43c6e3a-4887-4f78-a1db-700af2a8b3fd' OR ([EntityID] = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND [RelatedEntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityJoinField] = 'CredentialID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c43c6e3a-4887-4f78-a1db-700af2a8b3fd', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'CredentialID', 'One To Many', 1, 1, 23, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: Inbox Accounts (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ecb07d10-901c-4e21-bc90-dc92da014cb5' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ecb07d10-901c-4e21-bc90-dc92da014cb5', 'B37E9516-3933-4B91-899B-9B192F025C71', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'UserConnectedAccountID', 'One To Many', 1, 1, 5, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: AI Prompt Runs -> MJ: Inbox Threads (One To Many via TriagePromptRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '7fdbc75d-bf85-41b3-bbb6-22094c784285' OR ([EntityID] = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND [RelatedEntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND [RelatedEntityJoinField] = 'TriagePromptRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('7fdbc75d-bf85-41b3-bbb6-22094c784285', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'TriagePromptRunID', 'One To Many', 1, 1, 19, GETUTCDATE(), GETUTCDATE())
   END;



/* Create Entity Relationship: MJ: Inbox Messages -> MJ: Inbox Entity Links (One To Many via MessageID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd3fcc9fa-412b-423d-a86b-e65e83506e5d' OR ([EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND [RelatedEntityJoinField] = 'MessageID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d3fcc9fa-412b-423d-a86b-e65e83506e5d', '70907986-0493-4DF3-BB58-F475214FABE3', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'MessageID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* SQL text to update entity field related entity name field map for entity field ID 9294FB10-C737-4870-8502-7A5690CB29AD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='9294FB10-C737-4870-8502-7A5690CB29AD', @RelatedEntityNameFieldMap='ChannelType';


/* SQL text to update entity field related entity name field map for entity field ID FCA054A9-217C-481E-A3B6-168183EBD5CD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FCA054A9-217C-481E-A3B6-168183EBD5CD', @RelatedEntityNameFieldMap='AIAgent';


/* SQL text to update entity field related entity name field map for entity field ID E879F9F4-7ADC-4CDF-921B-57EAA38AA125 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='E879F9F4-7ADC-4CDF-921B-57EAA38AA125', @RelatedEntityNameFieldMap='Parent';


/* SQL text to update entity field related entity name field map for entity field ID F32C5FDC-0C7D-4C45-85D5-77E5D7663C5E */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F32C5FDC-0C7D-4C45-85D5-77E5D7663C5E', @RelatedEntityNameFieldMap='UserConnectedAccountType';


/* SQL text to update entity field related entity name field map for entity field ID 46FCAD68-4C6A-4239-95A2-5B78598505E4 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='46FCAD68-4C6A-4239-95A2-5B78598505E4', @RelatedEntityNameFieldMap='ResolvedForUser';


/* SQL text to update entity field related entity name field map for entity field ID 6D65DCB5-0FD8-485C-8DF4-CAB30B8719B9 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='6D65DCB5-0FD8-485C-8DF4-CAB30B8719B9', @RelatedEntityNameFieldMap='OwnerUser';


/* SQL text to update entity field related entity name field map for entity field ID 87A7E36B-C79F-42FE-9FF0-6BB2D8FACB9F */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='87A7E36B-C79F-42FE-9FF0-6BB2D8FACB9F', @RelatedEntityNameFieldMap='TargetEntity';


/* SQL text to update entity field related entity name field map for entity field ID 98F01A22-A782-47CB-8D13-BB81BC8910AA */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='98F01A22-A782-47CB-8D13-BB81BC8910AA', @RelatedEntityNameFieldMap='OwnerUser';


/* SQL text to update entity field related entity name field map for entity field ID 102914B4-B328-4B5E-BEC2-7C88D43E65C3 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='102914B4-B328-4B5E-BEC2-7C88D43E65C3', @RelatedEntityNameFieldMap='Credential';


/* SQL text to update entity field related entity name field map for entity field ID 28BEC94C-49FC-4D74-BE9F-2E44AE8E8619 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='28BEC94C-49FC-4D74-BE9F-2E44AE8E8619', @RelatedEntityNameFieldMap='Resolver';


/* SQL text to update entity field related entity name field map for entity field ID 21236337-695D-4346-8000-7780684C057A */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='21236337-695D-4346-8000-7780684C057A', @RelatedEntityNameFieldMap='PromotionSink';


/* Index for Foreign Keys for InboxAccount */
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
    MJCredential_CredentialID.[Name] AS [Credential]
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
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: Permissions for vwInboxAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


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
    @IsActive bit = NULL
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
                [IsActive]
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
                ISNULL(@IsActive, 1)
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
                [IsActive]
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
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] TO [cdp_Developer], [cdp_Integration];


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
    @IsActive bit = NULL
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

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] TO [cdp_Developer], [cdp_Integration]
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


/* spUpdate Permissions for MJ: Inbox Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] TO [cdp_Developer], [cdp_Integration];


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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxAgentExtension */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AIAgentID in table InboxAgentExtension
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxAgentExtension_AIAgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAgentExtension]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxAgentExtension]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AIAgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxAgentExtension_AIAgentID ON [${flyway:defaultSchema}].[InboxAgentExtension] ([AIAgentID]);


/* Base View SQL for MJ: Inbox Agent Extensions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: vwInboxAgentExtensions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Agent Extensions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxAgentExtension
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxAgentExtensions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxAgentExtensions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxAgentExtensions]
AS
SELECT
    i.*,
    MJAIAgent_AIAgentID.[Name] AS [AIAgent]
FROM
    [${flyway:defaultSchema}].[InboxAgentExtension] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AIAgentID
  ON
    [i].[AIAgentID] = MJAIAgent_AIAgentID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAgentExtensions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Agent Extensions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: Permissions for vwInboxAgentExtensions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAgentExtensions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Agent Extensions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: spCreateInboxAgentExtension
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxAgentExtension
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxAgentExtension]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAgentExtension];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAgentExtension]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @DisplayName nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255),
    @AIAgentID_Clear bit = 0,
    @AIAgentID uniqueidentifier = NULL,
    @UISlotsJSON nvarchar(MAX),
    @SubscribedEventsJSON nvarchar(MAX),
    @RequiredScopesJSON nvarchar(MAX),
    @Priority int = NULL,
    @IsEnabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxAgentExtension]
            (
                [ID],
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [AIAgentID],
                [UISlotsJSON],
                [SubscribedEventsJSON],
                [RequiredScopesJSON],
                [Priority],
                [IsEnabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                CASE WHEN @AIAgentID_Clear = 1 THEN NULL ELSE ISNULL(@AIAgentID, NULL) END,
                @UISlotsJSON,
                @SubscribedEventsJSON,
                @RequiredScopesJSON,
                ISNULL(@Priority, 100),
                ISNULL(@IsEnabled, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxAgentExtension]
            (
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [AIAgentID],
                [UISlotsJSON],
                [SubscribedEventsJSON],
                [RequiredScopesJSON],
                [Priority],
                [IsEnabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                CASE WHEN @AIAgentID_Clear = 1 THEN NULL ELSE ISNULL(@AIAgentID, NULL) END,
                @UISlotsJSON,
                @SubscribedEventsJSON,
                @RequiredScopesJSON,
                ISNULL(@Priority, 100),
                ISNULL(@IsEnabled, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxAgentExtensions] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAgentExtension] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Agent Extensions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAgentExtension] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Agent Extensions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: spUpdateInboxAgentExtension
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxAgentExtension
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxAgentExtension]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAgentExtension];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAgentExtension]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @DisplayName nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255) = NULL,
    @AIAgentID_Clear bit = 0,
    @AIAgentID uniqueidentifier = NULL,
    @UISlotsJSON nvarchar(MAX) = NULL,
    @SubscribedEventsJSON nvarchar(MAX) = NULL,
    @RequiredScopesJSON nvarchar(MAX) = NULL,
    @Priority int = NULL,
    @IsEnabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxAgentExtension]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [DisplayName] = ISNULL(@DisplayName, [DisplayName]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [DriverClass] = ISNULL(@DriverClass, [DriverClass]),
        [AIAgentID] = CASE WHEN @AIAgentID_Clear = 1 THEN NULL ELSE ISNULL(@AIAgentID, [AIAgentID]) END,
        [UISlotsJSON] = ISNULL(@UISlotsJSON, [UISlotsJSON]),
        [SubscribedEventsJSON] = ISNULL(@SubscribedEventsJSON, [SubscribedEventsJSON]),
        [RequiredScopesJSON] = ISNULL(@RequiredScopesJSON, [RequiredScopesJSON]),
        [Priority] = ISNULL(@Priority, [Priority]),
        [IsEnabled] = ISNULL(@IsEnabled, [IsEnabled]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxAgentExtensions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxAgentExtensions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAgentExtension] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxAgentExtension table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxAgentExtension]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxAgentExtension];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxAgentExtension
ON [${flyway:defaultSchema}].[InboxAgentExtension]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxAgentExtension]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxAgentExtension] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Agent Extensions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAgentExtension] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Agent Extensions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Agent Extensions
-- Item: spDeleteInboxAgentExtension
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxAgentExtension
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxAgentExtension]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxAgentExtension];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxAgentExtension]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxAgentExtension]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAgentExtension] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Agent Extensions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAgentExtension] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxCategory */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ParentID in table InboxCategory
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxCategory_ParentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxCategory]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxCategory]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxCategory_ParentID ON [${flyway:defaultSchema}].[InboxCategory] ([ParentID]);

-- Index for foreign key OwnerUserID in table InboxCategory
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxCategory_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxCategory]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxCategory]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxCategory_OwnerUserID ON [${flyway:defaultSchema}].[InboxCategory] ([OwnerUserID]);


/* Base View SQL for MJ: Inbox Categories */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: vwInboxCategories
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Categories
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxCategory
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxCategories]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxCategories];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxCategories]
AS
SELECT
    i.*,
    MJInboxCategory_ParentID.[Name] AS [Parent],
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[InboxCategory] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxCategory] AS MJInboxCategory_ParentID
  ON
    [i].[ParentID] = MJInboxCategory_ParentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxCategories] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Categories */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: Permissions for vwInboxCategories
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxCategories] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Categories */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: spCreateInboxCategory
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxCategory
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxCategory]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxCategory];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxCategory]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @ColorToken_Clear bit = 0,
    @ColorToken nvarchar(50) = NULL,
    @SortOrder int = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxCategory]
            (
                [ID],
                [Name],
                [Description],
                [ParentID],
                [Icon],
                [ColorToken],
                [SortOrder],
                [OwnerUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @ColorToken_Clear = 1 THEN NULL ELSE ISNULL(@ColorToken, NULL) END,
                ISNULL(@SortOrder, 0),
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxCategory]
            (
                [Name],
                [Description],
                [ParentID],
                [Icon],
                [ColorToken],
                [SortOrder],
                [OwnerUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @ColorToken_Clear = 1 THEN NULL ELSE ISNULL(@ColorToken, NULL) END,
                ISNULL(@SortOrder, 0),
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxCategories] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxCategory] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Categories */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxCategory] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Categories */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: spUpdateInboxCategory
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxCategory
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxCategory]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxCategory];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxCategory]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @ColorToken_Clear bit = 0,
    @ColorToken nvarchar(50) = NULL,
    @SortOrder int = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxCategory]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [ParentID] = CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, [ParentID]) END,
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [ColorToken] = CASE WHEN @ColorToken_Clear = 1 THEN NULL ELSE ISNULL(@ColorToken, [ColorToken]) END,
        [SortOrder] = ISNULL(@SortOrder, [SortOrder]),
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxCategories] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxCategories]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxCategory] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxCategory table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxCategory]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxCategory];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxCategory
ON [${flyway:defaultSchema}].[InboxCategory]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxCategory]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxCategory] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Categories */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxCategory] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Categories */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Categories
-- Item: spDeleteInboxCategory
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxCategory
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxCategory]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxCategory];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxCategory]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxCategory]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxCategory] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Categories */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxCategory] TO [cdp_Developer], [cdp_Integration];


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


/* Index for Foreign Keys for InboxEntityLink */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ThreadID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ThreadID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_ThreadID ON [${flyway:defaultSchema}].[InboxEntityLink] ([ThreadID]);

-- Index for foreign key MessageID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_MessageID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MessageID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_MessageID ON [${flyway:defaultSchema}].[InboxEntityLink] ([MessageID]);

-- Index for foreign key ResolvedForUserID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolvedForUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResolvedForUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolvedForUserID ON [${flyway:defaultSchema}].[InboxEntityLink] ([ResolvedForUserID]);

-- Index for foreign key TargetEntityID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_TargetEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TargetEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_TargetEntityID ON [${flyway:defaultSchema}].[InboxEntityLink] ([TargetEntityID]);

-- Index for foreign key ResolverID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolverID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResolverID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolverID ON [${flyway:defaultSchema}].[InboxEntityLink] ([ResolverID]);

-- Index for foreign key PromotionSinkID in table InboxEntityLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_PromotionSinkID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxEntityLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PromotionSinkID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxEntityLink_PromotionSinkID ON [${flyway:defaultSchema}].[InboxEntityLink] ([PromotionSinkID]);


/* Base View SQL for MJ: Inbox Entity Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: vwInboxEntityLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Entity Links
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxEntityLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxEntityLinks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxEntityLinks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxEntityLinks]
AS
SELECT
    i.*,
    MJUser_ResolvedForUserID.[Name] AS [ResolvedForUser],
    MJEntity_TargetEntityID.[Name] AS [TargetEntity],
    MJInboxEntityResolver_ResolverID.[Name] AS [Resolver],
    MJInboxPromotionSink_PromotionSinkID.[Name] AS [PromotionSink]
FROM
    [${flyway:defaultSchema}].[InboxEntityLink] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_ResolvedForUserID
  ON
    [i].[ResolvedForUserID] = MJUser_ResolvedForUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_TargetEntityID
  ON
    [i].[TargetEntityID] = MJEntity_TargetEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxEntityResolver] AS MJInboxEntityResolver_ResolverID
  ON
    [i].[ResolverID] = MJInboxEntityResolver_ResolverID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxPromotionSink] AS MJInboxPromotionSink_PromotionSinkID
  ON
    [i].[PromotionSinkID] = MJInboxPromotionSink_PromotionSinkID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxEntityLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Entity Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: Permissions for vwInboxEntityLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxEntityLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Entity Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: spCreateInboxEntityLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxEntityLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxEntityLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxEntityLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxEntityLink]
    @ID uniqueidentifier = NULL,
    @ThreadID uniqueidentifier,
    @MessageID_Clear bit = 0,
    @MessageID uniqueidentifier = NULL,
    @ResolvedForUserID uniqueidentifier,
    @TargetEntityID uniqueidentifier,
    @TargetRecordID nvarchar(450),
    @TargetDisplayName_Clear bit = 0,
    @TargetDisplayName nvarchar(255) = NULL,
    @LinkKind nvarchar(30) = NULL,
    @ResolverID uniqueidentifier,
    @TextQuoteAnchorJSON_Clear bit = 0,
    @TextQuoteAnchorJSON nvarchar(MAX) = NULL,
    @Confidence decimal(5, 4) = NULL,
    @State nvarchar(20) = NULL,
    @PromotionSinkID_Clear bit = 0,
    @PromotionSinkID uniqueidentifier = NULL,
    @SinkRecordID_Clear bit = 0,
    @SinkRecordID nvarchar(450) = NULL,
    @RedactedSnapshotText_Clear bit = 0,
    @RedactedSnapshotText nvarchar(MAX) = NULL,
    @RedactionsJSON_Clear bit = 0,
    @RedactionsJSON nvarchar(MAX) = NULL,
    @PreflightWarningsJSON_Clear bit = 0,
    @PreflightWarningsJSON nvarchar(MAX) = NULL,
    @PromotedAt_Clear bit = 0,
    @PromotedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxEntityLink]
            (
                [ID],
                [ThreadID],
                [MessageID],
                [ResolvedForUserID],
                [TargetEntityID],
                [TargetRecordID],
                [TargetDisplayName],
                [LinkKind],
                [ResolverID],
                [TextQuoteAnchorJSON],
                [Confidence],
                [State],
                [PromotionSinkID],
                [SinkRecordID],
                [RedactedSnapshotText],
                [RedactionsJSON],
                [PreflightWarningsJSON],
                [PromotedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ThreadID,
                CASE WHEN @MessageID_Clear = 1 THEN NULL ELSE ISNULL(@MessageID, NULL) END,
                @ResolvedForUserID,
                @TargetEntityID,
                @TargetRecordID,
                CASE WHEN @TargetDisplayName_Clear = 1 THEN NULL ELSE ISNULL(@TargetDisplayName, NULL) END,
                ISNULL(@LinkKind, 'Inline T0'),
                @ResolverID,
                CASE WHEN @TextQuoteAnchorJSON_Clear = 1 THEN NULL ELSE ISNULL(@TextQuoteAnchorJSON, NULL) END,
                ISNULL(@Confidence, 1.0000),
                ISNULL(@State, 'Active'),
                CASE WHEN @PromotionSinkID_Clear = 1 THEN NULL ELSE ISNULL(@PromotionSinkID, NULL) END,
                CASE WHEN @SinkRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SinkRecordID, NULL) END,
                CASE WHEN @RedactedSnapshotText_Clear = 1 THEN NULL ELSE ISNULL(@RedactedSnapshotText, NULL) END,
                CASE WHEN @RedactionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RedactionsJSON, NULL) END,
                CASE WHEN @PreflightWarningsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PreflightWarningsJSON, NULL) END,
                CASE WHEN @PromotedAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxEntityLink]
            (
                [ThreadID],
                [MessageID],
                [ResolvedForUserID],
                [TargetEntityID],
                [TargetRecordID],
                [TargetDisplayName],
                [LinkKind],
                [ResolverID],
                [TextQuoteAnchorJSON],
                [Confidence],
                [State],
                [PromotionSinkID],
                [SinkRecordID],
                [RedactedSnapshotText],
                [RedactionsJSON],
                [PreflightWarningsJSON],
                [PromotedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ThreadID,
                CASE WHEN @MessageID_Clear = 1 THEN NULL ELSE ISNULL(@MessageID, NULL) END,
                @ResolvedForUserID,
                @TargetEntityID,
                @TargetRecordID,
                CASE WHEN @TargetDisplayName_Clear = 1 THEN NULL ELSE ISNULL(@TargetDisplayName, NULL) END,
                ISNULL(@LinkKind, 'Inline T0'),
                @ResolverID,
                CASE WHEN @TextQuoteAnchorJSON_Clear = 1 THEN NULL ELSE ISNULL(@TextQuoteAnchorJSON, NULL) END,
                ISNULL(@Confidence, 1.0000),
                ISNULL(@State, 'Active'),
                CASE WHEN @PromotionSinkID_Clear = 1 THEN NULL ELSE ISNULL(@PromotionSinkID, NULL) END,
                CASE WHEN @SinkRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SinkRecordID, NULL) END,
                CASE WHEN @RedactedSnapshotText_Clear = 1 THEN NULL ELSE ISNULL(@RedactedSnapshotText, NULL) END,
                CASE WHEN @RedactionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RedactionsJSON, NULL) END,
                CASE WHEN @PreflightWarningsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PreflightWarningsJSON, NULL) END,
                CASE WHEN @PromotedAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxEntityLinks] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityLink] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Entity Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityLink] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Entity Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: spUpdateInboxEntityLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxEntityLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxEntityLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxEntityLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxEntityLink]
    @ID uniqueidentifier,
    @ThreadID uniqueidentifier = NULL,
    @MessageID_Clear bit = 0,
    @MessageID uniqueidentifier = NULL,
    @ResolvedForUserID uniqueidentifier = NULL,
    @TargetEntityID uniqueidentifier = NULL,
    @TargetRecordID nvarchar(450) = NULL,
    @TargetDisplayName_Clear bit = 0,
    @TargetDisplayName nvarchar(255) = NULL,
    @LinkKind nvarchar(30) = NULL,
    @ResolverID uniqueidentifier = NULL,
    @TextQuoteAnchorJSON_Clear bit = 0,
    @TextQuoteAnchorJSON nvarchar(MAX) = NULL,
    @Confidence decimal(5, 4) = NULL,
    @State nvarchar(20) = NULL,
    @PromotionSinkID_Clear bit = 0,
    @PromotionSinkID uniqueidentifier = NULL,
    @SinkRecordID_Clear bit = 0,
    @SinkRecordID nvarchar(450) = NULL,
    @RedactedSnapshotText_Clear bit = 0,
    @RedactedSnapshotText nvarchar(MAX) = NULL,
    @RedactionsJSON_Clear bit = 0,
    @RedactionsJSON nvarchar(MAX) = NULL,
    @PreflightWarningsJSON_Clear bit = 0,
    @PreflightWarningsJSON nvarchar(MAX) = NULL,
    @PromotedAt_Clear bit = 0,
    @PromotedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxEntityLink]
    SET
        [ThreadID] = ISNULL(@ThreadID, [ThreadID]),
        [MessageID] = CASE WHEN @MessageID_Clear = 1 THEN NULL ELSE ISNULL(@MessageID, [MessageID]) END,
        [ResolvedForUserID] = ISNULL(@ResolvedForUserID, [ResolvedForUserID]),
        [TargetEntityID] = ISNULL(@TargetEntityID, [TargetEntityID]),
        [TargetRecordID] = ISNULL(@TargetRecordID, [TargetRecordID]),
        [TargetDisplayName] = CASE WHEN @TargetDisplayName_Clear = 1 THEN NULL ELSE ISNULL(@TargetDisplayName, [TargetDisplayName]) END,
        [LinkKind] = ISNULL(@LinkKind, [LinkKind]),
        [ResolverID] = ISNULL(@ResolverID, [ResolverID]),
        [TextQuoteAnchorJSON] = CASE WHEN @TextQuoteAnchorJSON_Clear = 1 THEN NULL ELSE ISNULL(@TextQuoteAnchorJSON, [TextQuoteAnchorJSON]) END,
        [Confidence] = ISNULL(@Confidence, [Confidence]),
        [State] = ISNULL(@State, [State]),
        [PromotionSinkID] = CASE WHEN @PromotionSinkID_Clear = 1 THEN NULL ELSE ISNULL(@PromotionSinkID, [PromotionSinkID]) END,
        [SinkRecordID] = CASE WHEN @SinkRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SinkRecordID, [SinkRecordID]) END,
        [RedactedSnapshotText] = CASE WHEN @RedactedSnapshotText_Clear = 1 THEN NULL ELSE ISNULL(@RedactedSnapshotText, [RedactedSnapshotText]) END,
        [RedactionsJSON] = CASE WHEN @RedactionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@RedactionsJSON, [RedactionsJSON]) END,
        [PreflightWarningsJSON] = CASE WHEN @PreflightWarningsJSON_Clear = 1 THEN NULL ELSE ISNULL(@PreflightWarningsJSON, [PreflightWarningsJSON]) END,
        [PromotedAt] = CASE WHEN @PromotedAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedAt, [PromotedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxEntityLinks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxEntityLinks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityLink] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxEntityLink table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxEntityLink]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxEntityLink];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxEntityLink
ON [${flyway:defaultSchema}].[InboxEntityLink]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxEntityLink]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxEntityLink] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Entity Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityLink] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Entity Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Links
-- Item: spDeleteInboxEntityLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxEntityLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxEntityLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxEntityLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxEntityLink]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxEntityLink]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityLink] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Entity Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityLink] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxEntityResolver */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;


/* Base View SQL for MJ: Inbox Entity Resolvers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: vwInboxEntityResolvers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Entity Resolvers
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxEntityResolver
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxEntityResolvers]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxEntityResolvers];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxEntityResolvers]
AS
SELECT
    i.*
FROM
    [${flyway:defaultSchema}].[InboxEntityResolver] AS i
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxEntityResolvers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Entity Resolvers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: Permissions for vwInboxEntityResolvers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxEntityResolvers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Entity Resolvers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: spCreateInboxEntityResolver
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxEntityResolver
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxEntityResolver]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxEntityResolver];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxEntityResolver]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @DriverClass nvarchar(255),
    @Priority int = NULL,
    @IsEnabled bit = NULL,
    @ConfigurationJSON_Clear bit = 0,
    @ConfigurationJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxEntityResolver]
            (
                [ID],
                [Name],
                [Description],
                [DriverClass],
                [Priority],
                [IsEnabled],
                [ConfigurationJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                ISNULL(@Priority, 100),
                ISNULL(@IsEnabled, 1),
                CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxEntityResolver]
            (
                [Name],
                [Description],
                [DriverClass],
                [Priority],
                [IsEnabled],
                [ConfigurationJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                ISNULL(@Priority, 100),
                ISNULL(@IsEnabled, 1),
                CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxEntityResolvers] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityResolver] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Entity Resolvers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityResolver] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Entity Resolvers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: spUpdateInboxEntityResolver
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxEntityResolver
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxEntityResolver]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxEntityResolver];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxEntityResolver]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @DriverClass nvarchar(255) = NULL,
    @Priority int = NULL,
    @IsEnabled bit = NULL,
    @ConfigurationJSON_Clear bit = 0,
    @ConfigurationJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxEntityResolver]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [DriverClass] = ISNULL(@DriverClass, [DriverClass]),
        [Priority] = ISNULL(@Priority, [Priority]),
        [IsEnabled] = ISNULL(@IsEnabled, [IsEnabled]),
        [ConfigurationJSON] = CASE WHEN @ConfigurationJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationJSON, [ConfigurationJSON]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxEntityResolvers] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxEntityResolvers]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityResolver] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxEntityResolver table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxEntityResolver]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxEntityResolver];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxEntityResolver
ON [${flyway:defaultSchema}].[InboxEntityResolver]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxEntityResolver]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxEntityResolver] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Entity Resolvers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityResolver] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Entity Resolvers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Entity Resolvers
-- Item: spDeleteInboxEntityResolver
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxEntityResolver
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxEntityResolver]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxEntityResolver];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxEntityResolver]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxEntityResolver]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityResolver] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Entity Resolvers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityResolver] TO [cdp_Developer], [cdp_Integration];


/* SQL text to update entity field related entity name field map for entity field ID 97BC43AA-F96F-4213-836F-52A5589A37B6 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='97BC43AA-F96F-4213-836F-52A5589A37B6', @RelatedEntityNameFieldMap='Role';


/* SQL text to update entity field related entity name field map for entity field ID 3CE6CB45-1B19-48F8-AEF6-346882134A42 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='3CE6CB45-1B19-48F8-AEF6-346882134A42', @RelatedEntityNameFieldMap='OwnerUser';


/* SQL text to update entity field related entity name field map for entity field ID 2606D26A-D9BC-49EE-80D0-A34D3A226770 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='2606D26A-D9BC-49EE-80D0-A34D3A226770', @RelatedEntityNameFieldMap='OwnerUser';


/* SQL text to update entity field related entity name field map for entity field ID B2BF4F4F-C59A-4049-8075-804FD8B6D8B6 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B2BF4F4F-C59A-4049-8075-804FD8B6D8B6', @RelatedEntityNameFieldMap='OwnerUser';


/* SQL text to update entity field related entity name field map for entity field ID 311011D1-1776-4DAF-9A46-339232ABD8CD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='311011D1-1776-4DAF-9A46-339232ABD8CD', @RelatedEntityNameFieldMap='AssignedUser';


/* SQL text to update entity field related entity name field map for entity field ID BD34BD68-AD87-451B-9D97-93B8E22071F5 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='BD34BD68-AD87-451B-9D97-93B8E22071F5', @RelatedEntityNameFieldMap='InitiatedByAgentRun';


/* SQL text to update entity field related entity name field map for entity field ID B1F3CB4D-935F-4C5F-8CA5-596A79A02578 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B1F3CB4D-935F-4C5F-8CA5-596A79A02578', @RelatedEntityNameFieldMap='User';


/* SQL text to update entity field related entity name field map for entity field ID CEE32F1A-67FD-41EF-B33B-49102541160D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='CEE32F1A-67FD-41EF-B33B-49102541160D', @RelatedEntityNameFieldMap='TriageCategory';


/* SQL text to update entity field related entity name field map for entity field ID 251BD908-661C-4F0A-8F1D-2896E784D99D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='251BD908-661C-4F0A-8F1D-2896E784D99D', @RelatedEntityNameFieldMap='DefaultTriagePrompt';


/* SQL text to update entity field related entity name field map for entity field ID B9B38D0F-7E94-492B-B51F-BCBF75060DE3 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B9B38D0F-7E94-492B-B51F-BCBF75060DE3', @RelatedEntityNameFieldMap='ActionExecutionLog';


/* SQL text to update entity field related entity name field map for entity field ID 551F33D3-7378-491D-994D-E037BAC53478 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='551F33D3-7378-491D-994D-E037BAC53478', @RelatedEntityNameFieldMap='DefaultDraftPrompt';


/* SQL text to update entity field related entity name field map for entity field ID 163C0298-9FFC-4B58-B842-FE37E8106820 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='163C0298-9FFC-4B58-B842-FE37E8106820', @RelatedEntityNameFieldMap='TriagePromptRun';


/* SQL text to update entity field related entity name field map for entity field ID 8D589F89-9DC7-466B-AC44-6991ECA533E1 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='8D589F89-9DC7-466B-AC44-6991ECA533E1', @RelatedEntityNameFieldMap='DefaultEntityLinkPrompt';


/* Index for Foreign Keys for InboxGovernancePolicy */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key RoleID in table InboxGovernancePolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_RoleID ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([RoleID]);

-- Index for foreign key UserID in table InboxGovernancePolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_UserID ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([UserID]);

-- Index for foreign key DefaultTriagePromptID in table InboxGovernancePolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultTriagePromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultTriagePromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultTriagePromptID ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([DefaultTriagePromptID]);

-- Index for foreign key DefaultDraftPromptID in table InboxGovernancePolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultDraftPromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultDraftPromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultDraftPromptID ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([DefaultDraftPromptID]);

-- Index for foreign key DefaultEntityLinkPromptID in table InboxGovernancePolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultEntityLinkPromptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxGovernancePolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultEntityLinkPromptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultEntityLinkPromptID ON [${flyway:defaultSchema}].[InboxGovernancePolicy] ([DefaultEntityLinkPromptID]);


/* Base View SQL for MJ: Inbox Governance Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: vwInboxGovernancePolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Governance Policies
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxGovernancePolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxGovernancePolicies]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxGovernancePolicies];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxGovernancePolicies]
AS
SELECT
    i.*,
    MJRole_RoleID.[Name] AS [Role],
    MJUser_UserID.[Name] AS [User],
    MJAIPrompt_DefaultTriagePromptID.[Name] AS [DefaultTriagePrompt],
    MJAIPrompt_DefaultDraftPromptID.[Name] AS [DefaultDraftPrompt],
    MJAIPrompt_DefaultEntityLinkPromptID.[Name] AS [DefaultEntityLinkPrompt]
FROM
    [${flyway:defaultSchema}].[InboxGovernancePolicy] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [i].[RoleID] = MJRole_RoleID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [i].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_DefaultTriagePromptID
  ON
    [i].[DefaultTriagePromptID] = MJAIPrompt_DefaultTriagePromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_DefaultDraftPromptID
  ON
    [i].[DefaultDraftPromptID] = MJAIPrompt_DefaultDraftPromptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPrompt] AS MJAIPrompt_DefaultEntityLinkPromptID
  ON
    [i].[DefaultEntityLinkPromptID] = MJAIPrompt_DefaultEntityLinkPromptID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Governance Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: Permissions for vwInboxGovernancePolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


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
                ISNULL(@BodyRetentionDays, 90),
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
                ISNULL(@BodyRetentionDays, 90),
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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Governance Policies */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration];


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
        [BodyRetentionDays] = ISNULL(@BodyRetentionDays, [BodyRetentionDays]),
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

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration]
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


/* spUpdate Permissions for MJ: Inbox Governance Policies */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Governance Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Governance Policies
-- Item: spDeleteInboxGovernancePolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxGovernancePolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxGovernancePolicy]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Governance Policies */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy] TO [cdp_Developer], [cdp_Integration];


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
    MJActionExecutionLog_ActionExecutionLogID.[Action] AS [ActionExecutionLog]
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
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxMessages] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Messages */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Messages
-- Item: Permissions for vwInboxMessages
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxMessages] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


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
    @MetadataJSON nvarchar(MAX) = NULL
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
                [MetadataJSON]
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
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END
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
                [MetadataJSON]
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
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxMessages] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxMessage] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Messages */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxMessage] TO [cdp_Developer], [cdp_Integration];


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
    @MetadataJSON nvarchar(MAX) = NULL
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

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxMessage] TO [cdp_Developer], [cdp_Integration]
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


/* spUpdate Permissions for MJ: Inbox Messages */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxMessage] TO [cdp_Developer], [cdp_Integration];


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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxMessage] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Messages */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxMessage] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxPromotionSink */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;


/* Base View SQL for MJ: Inbox Promotion Sinks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: vwInboxPromotionSinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Promotion Sinks
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxPromotionSink
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxPromotionSinks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxPromotionSinks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxPromotionSinks]
AS
SELECT
    i.*
FROM
    [${flyway:defaultSchema}].[InboxPromotionSink] AS i
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxPromotionSinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Promotion Sinks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: Permissions for vwInboxPromotionSinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxPromotionSinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Promotion Sinks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: spCreateInboxPromotionSink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxPromotionSink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxPromotionSink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxPromotionSink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxPromotionSink]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @DisplayName nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255),
    @TargetEntitiesJSON_Clear bit = 0,
    @TargetEntitiesJSON nvarchar(MAX) = NULL,
    @SupportsRedaction bit = NULL,
    @SupportsWORM bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxPromotionSink]
            (
                [ID],
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [TargetEntitiesJSON],
                [SupportsRedaction],
                [SupportsWORM],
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
                CASE WHEN @TargetEntitiesJSON_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntitiesJSON, NULL) END,
                ISNULL(@SupportsRedaction, 1),
                ISNULL(@SupportsWORM, 0),
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxPromotionSink]
            (
                [Name],
                [DisplayName],
                [Description],
                [DriverClass],
                [TargetEntitiesJSON],
                [SupportsRedaction],
                [SupportsWORM],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @DriverClass,
                CASE WHEN @TargetEntitiesJSON_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntitiesJSON, NULL) END,
                ISNULL(@SupportsRedaction, 1),
                ISNULL(@SupportsWORM, 0),
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxPromotionSinks] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxPromotionSink] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Promotion Sinks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxPromotionSink] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Promotion Sinks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: spUpdateInboxPromotionSink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxPromotionSink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxPromotionSink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxPromotionSink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxPromotionSink]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @DisplayName nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @DriverClass nvarchar(255) = NULL,
    @TargetEntitiesJSON_Clear bit = 0,
    @TargetEntitiesJSON nvarchar(MAX) = NULL,
    @SupportsRedaction bit = NULL,
    @SupportsWORM bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxPromotionSink]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [DisplayName] = ISNULL(@DisplayName, [DisplayName]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [DriverClass] = ISNULL(@DriverClass, [DriverClass]),
        [TargetEntitiesJSON] = CASE WHEN @TargetEntitiesJSON_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntitiesJSON, [TargetEntitiesJSON]) END,
        [SupportsRedaction] = ISNULL(@SupportsRedaction, [SupportsRedaction]),
        [SupportsWORM] = ISNULL(@SupportsWORM, [SupportsWORM]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxPromotionSinks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxPromotionSinks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxPromotionSink] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxPromotionSink table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxPromotionSink]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxPromotionSink];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxPromotionSink
ON [${flyway:defaultSchema}].[InboxPromotionSink]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxPromotionSink]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxPromotionSink] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Promotion Sinks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxPromotionSink] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Promotion Sinks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Promotion Sinks
-- Item: spDeleteInboxPromotionSink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxPromotionSink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxPromotionSink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxPromotionSink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxPromotionSink]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxPromotionSink]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxPromotionSink] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Promotion Sinks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxPromotionSink] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxRule */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table InboxRule
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxRule_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxRule]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxRule]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxRule_OwnerUserID ON [${flyway:defaultSchema}].[InboxRule] ([OwnerUserID]);


/* Base View SQL for MJ: Inbox Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: vwInboxRules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Rules
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxRule
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxRules]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxRules];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxRules]
AS
SELECT
    i.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[InboxRule] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxRules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: Permissions for vwInboxRules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxRules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: spCreateInboxRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxRule]
    @ID uniqueidentifier = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @Scope nvarchar(20) = NULL,
    @Name nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @Priority int = NULL,
    @ConditionsJSON nvarchar(MAX),
    @ActionsJSON nvarchar(MAX),
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    IF @Scope IS NULL SET @Scope = User;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxRule]
            (
                [ID],
                [OwnerUserID],
                [Scope],
                [Name],
                [Description],
                [Priority],
                [ConditionsJSON],
                [ActionsJSON],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                @Scope,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Priority, 100),
                @ConditionsJSON,
                @ActionsJSON,
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxRule]
            (
                [OwnerUserID],
                [Scope],
                [Name],
                [Description],
                [Priority],
                [ConditionsJSON],
                [ActionsJSON],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                @Scope,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Priority, 100),
                @ConditionsJSON,
                @ActionsJSON,
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxRules] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxRule] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxRule] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: spUpdateInboxRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxRule]
    @ID uniqueidentifier,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @Scope nvarchar(20) = NULL,
    @Name nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @Priority int = NULL,
    @ConditionsJSON nvarchar(MAX) = NULL,
    @ActionsJSON nvarchar(MAX) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxRule]
    SET
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [Scope] = ISNULL(@Scope, [Scope]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Priority] = ISNULL(@Priority, [Priority]),
        [ConditionsJSON] = ISNULL(@ConditionsJSON, [ConditionsJSON]),
        [ActionsJSON] = ISNULL(@ActionsJSON, [ActionsJSON]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxRules] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxRules]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxRule] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxRule table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxRule]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxRule];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxRule
ON [${flyway:defaultSchema}].[InboxRule]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxRule]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxRule] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxRule] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Rules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Rules
-- Item: spDeleteInboxRule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxRule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxRule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxRule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxRule]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxRule]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxRule] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Rules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxRule] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for InboxThread */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AccountID in table InboxThread
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxThread_AccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxThread_AccountID ON [${flyway:defaultSchema}].[InboxThread] ([AccountID]);

-- Index for foreign key OwnerUserID in table InboxThread
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxThread_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxThread_OwnerUserID ON [${flyway:defaultSchema}].[InboxThread] ([OwnerUserID]);

-- Index for foreign key AssignedUserID in table InboxThread
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxThread_AssignedUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AssignedUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxThread_AssignedUserID ON [${flyway:defaultSchema}].[InboxThread] ([AssignedUserID]);

-- Index for foreign key TriageCategoryID in table InboxThread
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxThread_TriageCategoryID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TriageCategoryID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxThread_TriageCategoryID ON [${flyway:defaultSchema}].[InboxThread] ([TriageCategoryID]);

-- Index for foreign key TriagePromptRunID in table InboxThread
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_InboxThread_TriagePromptRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[InboxThread]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TriagePromptRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_InboxThread_TriagePromptRunID ON [${flyway:defaultSchema}].[InboxThread] ([TriagePromptRunID]);


/* Base View SQL for MJ: Inbox Threads */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: vwInboxThreads
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Threads
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxThread
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxThreads]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxThreads];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxThreads]
AS
SELECT
    i.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJUser_AssignedUserID.[Name] AS [AssignedUser],
    MJInboxCategory_TriageCategoryID.[Name] AS [TriageCategory],
    MJAIPromptRun_TriagePromptRunID.[RunName] AS [TriagePromptRun]
FROM
    [${flyway:defaultSchema}].[InboxThread] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_AssignedUserID
  ON
    [i].[AssignedUserID] = MJUser_AssignedUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxCategory] AS MJInboxCategory_TriageCategoryID
  ON
    [i].[TriageCategoryID] = MJInboxCategory_TriageCategoryID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPromptRun] AS MJAIPromptRun_TriagePromptRunID
  ON
    [i].[TriagePromptRunID] = MJAIPromptRun_TriagePromptRunID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxThreads] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* Base View Permissions SQL for MJ: Inbox Threads */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: Permissions for vwInboxThreads
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxThreads] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* spCreate SQL for MJ: Inbox Threads */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: spCreateInboxThread
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR InboxThread
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxThread]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxThread];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxThread]
    @ID uniqueidentifier = NULL,
    @AccountID uniqueidentifier,
    @OwnerUserID uniqueidentifier,
    @ProviderThreadID nvarchar(450),
    @Subject_Clear bit = 0,
    @Subject nvarchar(500) = NULL,
    @Snippet_Clear bit = 0,
    @Snippet nvarchar(1000) = NULL,
    @LastMessageAt datetimeoffset = NULL,
    @UnreadCount int = NULL,
    @MessageCount int = NULL,
    @IsRead bit = NULL,
    @IsArchived bit = NULL,
    @IsStarred bit = NULL,
    @NeedsReply bit = NULL,
    @SnoozedUntil_Clear bit = 0,
    @SnoozedUntil datetimeoffset = NULL,
    @IsExternalAudience bit = NULL,
    @ExternalParticipantsJSON_Clear bit = 0,
    @ExternalParticipantsJSON nvarchar(MAX) = NULL,
    @AssignedUserID_Clear bit = 0,
    @AssignedUserID uniqueidentifier = NULL,
    @CollapsedCount int = NULL,
    @TriageCategoryID_Clear bit = 0,
    @TriageCategoryID uniqueidentifier = NULL,
    @TriagePriority_Clear bit = 0,
    @TriagePriority nvarchar(20) = NULL,
    @TriageSummary_Clear bit = 0,
    @TriageSummary nvarchar(1000) = NULL,
    @TriagePromptRunID_Clear bit = 0,
    @TriagePromptRunID uniqueidentifier = NULL,
    @PromotionState nvarchar(30) = NULL,
    @DeletionState nvarchar(30) = NULL,
    @FirstConfirmAt_Clear bit = 0,
    @FirstConfirmAt datetimeoffset = NULL,
    @LegalHold bit = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[InboxThread]
            (
                [ID],
                [AccountID],
                [OwnerUserID],
                [ProviderThreadID],
                [Subject],
                [Snippet],
                [LastMessageAt],
                [UnreadCount],
                [MessageCount],
                [IsRead],
                [IsArchived],
                [IsStarred],
                [NeedsReply],
                [SnoozedUntil],
                [IsExternalAudience],
                [ExternalParticipantsJSON],
                [AssignedUserID],
                [CollapsedCount],
                [TriageCategoryID],
                [TriagePriority],
                [TriageSummary],
                [TriagePromptRunID],
                [PromotionState],
                [DeletionState],
                [FirstConfirmAt],
                [LegalHold],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AccountID,
                @OwnerUserID,
                @ProviderThreadID,
                CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, NULL) END,
                CASE WHEN @Snippet_Clear = 1 THEN NULL ELSE ISNULL(@Snippet, NULL) END,
                ISNULL(@LastMessageAt, sysdatetimeoffset()),
                ISNULL(@UnreadCount, 0),
                ISNULL(@MessageCount, 0),
                ISNULL(@IsRead, 0),
                ISNULL(@IsArchived, 0),
                ISNULL(@IsStarred, 0),
                ISNULL(@NeedsReply, 0),
                CASE WHEN @SnoozedUntil_Clear = 1 THEN NULL ELSE ISNULL(@SnoozedUntil, NULL) END,
                ISNULL(@IsExternalAudience, 0),
                CASE WHEN @ExternalParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExternalParticipantsJSON, NULL) END,
                CASE WHEN @AssignedUserID_Clear = 1 THEN NULL ELSE ISNULL(@AssignedUserID, NULL) END,
                ISNULL(@CollapsedCount, 0),
                CASE WHEN @TriageCategoryID_Clear = 1 THEN NULL ELSE ISNULL(@TriageCategoryID, NULL) END,
                CASE WHEN @TriagePriority_Clear = 1 THEN NULL ELSE ISNULL(@TriagePriority, NULL) END,
                CASE WHEN @TriageSummary_Clear = 1 THEN NULL ELSE ISNULL(@TriageSummary, NULL) END,
                CASE WHEN @TriagePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@TriagePromptRunID, NULL) END,
                ISNULL(@PromotionState, 'None'),
                ISNULL(@DeletionState, 'Active'),
                CASE WHEN @FirstConfirmAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstConfirmAt, NULL) END,
                ISNULL(@LegalHold, 0),
                ISNULL(@Status, 'Open')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[InboxThread]
            (
                [AccountID],
                [OwnerUserID],
                [ProviderThreadID],
                [Subject],
                [Snippet],
                [LastMessageAt],
                [UnreadCount],
                [MessageCount],
                [IsRead],
                [IsArchived],
                [IsStarred],
                [NeedsReply],
                [SnoozedUntil],
                [IsExternalAudience],
                [ExternalParticipantsJSON],
                [AssignedUserID],
                [CollapsedCount],
                [TriageCategoryID],
                [TriagePriority],
                [TriageSummary],
                [TriagePromptRunID],
                [PromotionState],
                [DeletionState],
                [FirstConfirmAt],
                [LegalHold],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AccountID,
                @OwnerUserID,
                @ProviderThreadID,
                CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, NULL) END,
                CASE WHEN @Snippet_Clear = 1 THEN NULL ELSE ISNULL(@Snippet, NULL) END,
                ISNULL(@LastMessageAt, sysdatetimeoffset()),
                ISNULL(@UnreadCount, 0),
                ISNULL(@MessageCount, 0),
                ISNULL(@IsRead, 0),
                ISNULL(@IsArchived, 0),
                ISNULL(@IsStarred, 0),
                ISNULL(@NeedsReply, 0),
                CASE WHEN @SnoozedUntil_Clear = 1 THEN NULL ELSE ISNULL(@SnoozedUntil, NULL) END,
                ISNULL(@IsExternalAudience, 0),
                CASE WHEN @ExternalParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExternalParticipantsJSON, NULL) END,
                CASE WHEN @AssignedUserID_Clear = 1 THEN NULL ELSE ISNULL(@AssignedUserID, NULL) END,
                ISNULL(@CollapsedCount, 0),
                CASE WHEN @TriageCategoryID_Clear = 1 THEN NULL ELSE ISNULL(@TriageCategoryID, NULL) END,
                CASE WHEN @TriagePriority_Clear = 1 THEN NULL ELSE ISNULL(@TriagePriority, NULL) END,
                CASE WHEN @TriageSummary_Clear = 1 THEN NULL ELSE ISNULL(@TriageSummary, NULL) END,
                CASE WHEN @TriagePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@TriagePromptRunID, NULL) END,
                ISNULL(@PromotionState, 'None'),
                ISNULL(@DeletionState, 'Active'),
                CASE WHEN @FirstConfirmAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstConfirmAt, NULL) END,
                ISNULL(@LegalHold, 0),
                ISNULL(@Status, 'Open')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwInboxThreads] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxThread] TO [cdp_Developer], [cdp_Integration];


/* spCreate Permissions for MJ: Inbox Threads */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxThread] TO [cdp_Developer], [cdp_Integration];


/* spUpdate SQL for MJ: Inbox Threads */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: spUpdateInboxThread
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR InboxThread
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxThread]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxThread];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxThread]
    @ID uniqueidentifier,
    @AccountID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @ProviderThreadID nvarchar(450) = NULL,
    @Subject_Clear bit = 0,
    @Subject nvarchar(500) = NULL,
    @Snippet_Clear bit = 0,
    @Snippet nvarchar(1000) = NULL,
    @LastMessageAt datetimeoffset = NULL,
    @UnreadCount int = NULL,
    @MessageCount int = NULL,
    @IsRead bit = NULL,
    @IsArchived bit = NULL,
    @IsStarred bit = NULL,
    @NeedsReply bit = NULL,
    @SnoozedUntil_Clear bit = 0,
    @SnoozedUntil datetimeoffset = NULL,
    @IsExternalAudience bit = NULL,
    @ExternalParticipantsJSON_Clear bit = 0,
    @ExternalParticipantsJSON nvarchar(MAX) = NULL,
    @AssignedUserID_Clear bit = 0,
    @AssignedUserID uniqueidentifier = NULL,
    @CollapsedCount int = NULL,
    @TriageCategoryID_Clear bit = 0,
    @TriageCategoryID uniqueidentifier = NULL,
    @TriagePriority_Clear bit = 0,
    @TriagePriority nvarchar(20) = NULL,
    @TriageSummary_Clear bit = 0,
    @TriageSummary nvarchar(1000) = NULL,
    @TriagePromptRunID_Clear bit = 0,
    @TriagePromptRunID uniqueidentifier = NULL,
    @PromotionState nvarchar(30) = NULL,
    @DeletionState nvarchar(30) = NULL,
    @FirstConfirmAt_Clear bit = 0,
    @FirstConfirmAt datetimeoffset = NULL,
    @LegalHold bit = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[InboxThread]
    SET
        [AccountID] = ISNULL(@AccountID, [AccountID]),
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [ProviderThreadID] = ISNULL(@ProviderThreadID, [ProviderThreadID]),
        [Subject] = CASE WHEN @Subject_Clear = 1 THEN NULL ELSE ISNULL(@Subject, [Subject]) END,
        [Snippet] = CASE WHEN @Snippet_Clear = 1 THEN NULL ELSE ISNULL(@Snippet, [Snippet]) END,
        [LastMessageAt] = ISNULL(@LastMessageAt, [LastMessageAt]),
        [UnreadCount] = ISNULL(@UnreadCount, [UnreadCount]),
        [MessageCount] = ISNULL(@MessageCount, [MessageCount]),
        [IsRead] = ISNULL(@IsRead, [IsRead]),
        [IsArchived] = ISNULL(@IsArchived, [IsArchived]),
        [IsStarred] = ISNULL(@IsStarred, [IsStarred]),
        [NeedsReply] = ISNULL(@NeedsReply, [NeedsReply]),
        [SnoozedUntil] = CASE WHEN @SnoozedUntil_Clear = 1 THEN NULL ELSE ISNULL(@SnoozedUntil, [SnoozedUntil]) END,
        [IsExternalAudience] = ISNULL(@IsExternalAudience, [IsExternalAudience]),
        [ExternalParticipantsJSON] = CASE WHEN @ExternalParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExternalParticipantsJSON, [ExternalParticipantsJSON]) END,
        [AssignedUserID] = CASE WHEN @AssignedUserID_Clear = 1 THEN NULL ELSE ISNULL(@AssignedUserID, [AssignedUserID]) END,
        [CollapsedCount] = ISNULL(@CollapsedCount, [CollapsedCount]),
        [TriageCategoryID] = CASE WHEN @TriageCategoryID_Clear = 1 THEN NULL ELSE ISNULL(@TriageCategoryID, [TriageCategoryID]) END,
        [TriagePriority] = CASE WHEN @TriagePriority_Clear = 1 THEN NULL ELSE ISNULL(@TriagePriority, [TriagePriority]) END,
        [TriageSummary] = CASE WHEN @TriageSummary_Clear = 1 THEN NULL ELSE ISNULL(@TriageSummary, [TriageSummary]) END,
        [TriagePromptRunID] = CASE WHEN @TriagePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@TriagePromptRunID, [TriagePromptRunID]) END,
        [PromotionState] = ISNULL(@PromotionState, [PromotionState]),
        [DeletionState] = ISNULL(@DeletionState, [DeletionState]),
        [FirstConfirmAt] = CASE WHEN @FirstConfirmAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstConfirmAt, [FirstConfirmAt]) END,
        [LegalHold] = ISNULL(@LegalHold, [LegalHold]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxThreads] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwInboxThreads]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxThread] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxThread table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateInboxThread]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateInboxThread];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateInboxThread
ON [${flyway:defaultSchema}].[InboxThread]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[InboxThread]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[InboxThread] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Inbox Threads */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxThread] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Inbox Threads */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Threads
-- Item: spDeleteInboxThread
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR InboxThread
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteInboxThread]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxThread];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteInboxThread]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[InboxThread]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxThread] TO [cdp_Developer], [cdp_Integration];


/* spDelete Permissions for MJ: Inbox Threads */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxThread] TO [cdp_Developer], [cdp_Integration];


/* SQL text to insert 24 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ea11e76b-ee14-45a7-9529-35cfab167b97' OR (EntityID = '6F39480F-4906-4558-941F-29F431B3BA3E' AND Name = 'UserConnectedAccountType')) BEGIN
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
            'ea11e76b-ee14-45a7-9529-35cfab167b97',
            '6F39480F-4906-4558-941F-29F431B3BA3E', -- Entity: MJ: Inbox Channel Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E'),
            'UserConnectedAccountType',
            'User Connected Account Type',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a9559c07-2a9d-4b12-a480-7d8fab09a9f7' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'OwnerUser')) BEGIN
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
            'a9559c07-2a9d-4b12-a480-7d8fab09a9f7',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'OwnerUser',
            'Owner User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '573fb57c-e445-47eb-93bd-bc975bfeee3e' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'AssignedUser')) BEGIN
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
            '573fb57c-e445-47eb-93bd-bc975bfeee3e',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'AssignedUser',
            'Assigned User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22bcfc1b-cfc0-4d1b-95a5-344d35e251c2' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriageCategory')) BEGIN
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
            '22bcfc1b-cfc0-4d1b-95a5-344d35e251c2',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriageCategory',
            'Triage Category',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b8348108-d508-427e-a289-20b185759b58' OR (EntityID = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND Name = 'TriagePromptRun')) BEGIN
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
            'b8348108-d508-427e-a289-20b185759b58',
            '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', -- Entity: MJ: Inbox Threads
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'),
            'TriagePromptRun',
            'Triage Prompt Run',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2d77cc44-b8a2-44e4-8147-546620392f91' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'Parent')) BEGIN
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
            '2d77cc44-b8a2-44e4-8147-546620392f91',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'Parent',
            'Parent',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '85cf879b-8310-42a5-9100-93ac7501fd96' OR (EntityID = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND Name = 'OwnerUser')) BEGIN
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
            '85cf879b-8310-42a5-9100-93ac7501fd96',
            'A693997F-A5B9-4B0C-9B74-62FCE91131CD', -- Entity: MJ: Inbox Categories
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'),
            'OwnerUser',
            'Owner User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b2a3964b-2598-48d8-a92b-a36d05ff5ec6' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'ResolvedForUser')) BEGIN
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
            'b2a3964b-2598-48d8-a92b-a36d05ff5ec6',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'ResolvedForUser',
            'Resolved For User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e20e8bc3-12f6-4e57-acf9-810cfeb35b96' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'TargetEntity')) BEGIN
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
            'e20e8bc3-12f6-4e57-acf9-810cfeb35b96',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'TargetEntity',
            'Target Entity',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cbaa99b4-dd69-49ff-ab5f-eb8d2674d9f8' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'Resolver')) BEGIN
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
            'cbaa99b4-dd69-49ff-ab5f-eb8d2674d9f8',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'Resolver',
            'Resolver',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ce08bbeb-9fff-43d8-be32-2c67fcc12151' OR (EntityID = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND Name = 'PromotionSink')) BEGIN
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
            'ce08bbeb-9fff-43d8-be32-2c67fcc12151',
            'FC27A550-5ABC-44DD-A4D8-681547EC45E8', -- Entity: MJ: Inbox Entity Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'),
            'PromotionSink',
            'Promotion Sink',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '298b0908-d972-46f6-b910-39e9736dcec6' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ChannelType')) BEGIN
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
            '298b0908-d972-46f6-b910-39e9736dcec6',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ChannelType',
            'Channel Type',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1f1cad3c-e68b-42e4-9fe6-353af2964d7d' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'OwnerUser')) BEGIN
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
            '1f1cad3c-e68b-42e4-9fe6-353af2964d7d',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'OwnerUser',
            'Owner User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bd366b4b-d803-4c6d-918b-add0eab65d56' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'Credential')) BEGIN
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
            'bd366b4b-d803-4c6d-918b-add0eab65d56',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'Credential',
            'Credential',
            NULL,
            'nvarchar',
            400,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '619e9567-2d1e-4d05-b2ba-a4fe70bfbe55' OR (EntityID = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND Name = 'AIAgent')) BEGIN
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
            '619e9567-2d1e-4d05-b2ba-a4fe70bfbe55',
            '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', -- Entity: MJ: Inbox Agent Extensions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'),
            'AIAgent',
            'AI Agent',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a6db6e9b-2ba7-46a2-9a19-9ce506be53ac' OR (EntityID = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND Name = 'OwnerUser')) BEGIN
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
            'a6db6e9b-2ba7-46a2-9a19-9ce506be53ac',
            'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', -- Entity: MJ: Inbox Rules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'),
            'OwnerUser',
            'Owner User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '195c7797-5e7f-487a-b277-6387c317144a' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'Role')) BEGIN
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
            '195c7797-5e7f-487a-b277-6387c317144a',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'Role',
            'Role',
            NULL,
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '191ac500-3ff6-4d4e-b5ff-129c20dbf2ad' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'User')) BEGIN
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
            '191ac500-3ff6-4d4e-b5ff-129c20dbf2ad',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'User',
            'User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '173396f7-79c8-405c-99eb-9dfe8a5b2318' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultTriagePrompt')) BEGIN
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
            '173396f7-79c8-405c-99eb-9dfe8a5b2318',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultTriagePrompt',
            'Default Triage Prompt',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2891257f-0bd8-4daa-899a-667f1c2c3c6e' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultDraftPrompt')) BEGIN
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
            '2891257f-0bd8-4daa-899a-667f1c2c3c6e',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultDraftPrompt',
            'Default Draft Prompt',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '11b6e9a4-95df-4937-89ee-344db04fbd78' OR (EntityID = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND Name = 'DefaultEntityLinkPrompt')) BEGIN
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
            '11b6e9a4-95df-4937-89ee-344db04fbd78',
            '00047FDD-0029-4FFA-8F7B-F17AFF34355E', -- Entity: MJ: Inbox Governance Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'),
            'DefaultEntityLinkPrompt',
            'Default Entity Link Prompt',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '89cacbb5-f9c8-40cc-8cc6-00ab66f75859' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'OwnerUser')) BEGIN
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
            '89cacbb5-f9c8-40cc-8cc6-00ab66f75859',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'OwnerUser',
            'Owner User',
            NULL,
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '98e0645a-b7ab-4538-823c-0664a660eca4' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'InitiatedByAgentRun')) BEGIN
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
            '98e0645a-b7ab-4538-823c-0664a660eca4',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'InitiatedByAgentRun',
            'Initiated By Agent Run',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '511f59cf-2598-4fd1-9f16-37fb0201157b' OR (EntityID = '70907986-0493-4DF3-BB58-F475214FABE3' AND Name = 'ActionExecutionLog')) BEGIN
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
            '511f59cf-2598-4fd1-9f16-37fb0201157b',
            '70907986-0493-4DF3-BB58-F475214FABE3', -- Entity: MJ: Inbox Messages
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3'),
            'ActionExecutionLog',
            'Action Execution Log',
            NULL,
            'nvarchar',
            850,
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


/* SQL text to sync entity indexes (36 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '84906bf2-dc0f-4a19-ba63-2f02e4e7d3ea', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultDraftPromptID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultDraftPromptID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4ae049ca-8cd1-4dc4-b759-d209218c2ce9', ei.[ID], '551F33D3-7378-491D-994D-E037BAC53478', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultDraftPromptID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b849ed6f-b6af-455d-8200-732d6fad8a21', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultEntityLinkPromptID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultEntityLinkPromptID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '72ad30d9-ccec-41a1-8804-94d353a66c1f', ei.[ID], '8D589F89-9DC7-466B-AC44-6991ECA533E1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultEntityLinkPromptID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '799cc10f-555f-4bb7-a2a0-3dc56e213fd2', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultTriagePromptID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultTriagePromptID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd329070a-329b-4100-90be-4604240fa292', ei.[ID], '251BD908-661C-4F0A-8F1D-2896E784D99D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_DefaultTriagePromptID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c03befbc-fe8f-4ab6-940c-8a64acd2b406', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_RoleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_RoleID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '25b3a2d9-cc4d-4097-b0ca-899e1273eeeb', ei.[ID], '97BC43AA-F96F-4213-836F-52A5589A37B6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_RoleID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bdd0b1ed-1d50-4953-88b7-196bbe055a08', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_UserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '61e6fb40-091d-4668-9afc-da3f02fe3799', ei.[ID], 'B1F3CB4D-935F-4C5F-8CA5-596A79A02578', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxGovernancePolicy_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1b549357-1cc2-42b2-988a-d23935c24320', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'IDX_AUTO_MJ_FKEY_InboxAgentExtension_AIAgentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAgentExtension_AIAgentID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b32c537e-8051-418b-950f-a479e3fcc59c', ei.[ID], 'FCA054A9-217C-481E-A3B6-168183EBD5CD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAgentExtension_AIAgentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ef13c632-ba9a-4064-8760-95b3af90f2ed', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'IDX_AUTO_MJ_FKEY_InboxThread_AssignedUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_AssignedUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0a1d0b9a-f7ba-4332-a219-b0b88b1ea443', ei.[ID], '311011D1-1776-4DAF-9A46-339232ABD8CD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_AssignedUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '009a89e8-dae2-42d9-9f0a-b921d3f9ccc0', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'IDX_AUTO_MJ_FKEY_InboxThread_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_OwnerUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '07fcab38-1d0c-45d3-9031-cbdb03caf776', ei.[ID], 'B2BF4F4F-C59A-4049-8075-804FD8B6D8B6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6d5855d9-29df-4e1b-9a06-9a14aa6e9061', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'IDX_AUTO_MJ_FKEY_InboxThread_TriageCategoryID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_TriageCategoryID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bd82d340-b838-4a19-9fb6-34cfd8f538db', ei.[ID], 'CEE32F1A-67FD-41EF-B33B-49102541160D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_TriageCategoryID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'fbb7af21-96c1-44fd-ab52-876b5d4a82ce', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'IDX_AUTO_MJ_FKEY_InboxThread_TriagePromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_TriagePromptRunID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'edff299a-3775-4684-9f97-c16c688505bb', ei.[ID], '163C0298-9FFC-4B58-B842-FE37E8106820', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxThread_TriagePromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '18cde985-eaf7-4aaf-8618-bb10d79297fe', '6F39480F-4906-4558-941F-29F431B3BA3E', 'IDX_AUTO_MJ_FKEY_InboxChannelType_UserConnectedAccountTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxChannelType_UserConnectedAccountTypeID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0809eac3-3171-412e-b5bf-48b38e140f1e', ei.[ID], 'F32C5FDC-0C7D-4C45-85D5-77E5D7663C5E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '6F39480F-4906-4558-941F-29F431B3BA3E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxChannelType_UserConnectedAccountTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '73454591-6a82-433b-abe9-f098e36b8d65', '70907986-0493-4DF3-BB58-F475214FABE3', 'IDX_AUTO_MJ_FKEY_InboxMessage_ActionExecutionLogID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_ActionExecutionLogID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9aa8ce7e-f104-472f-b5ad-8f68a899550e', ei.[ID], 'B9B38D0F-7E94-492B-B51F-BCBF75060DE3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_ActionExecutionLogID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6b7d86b7-6deb-4b02-b631-8b13a197c708', '70907986-0493-4DF3-BB58-F475214FABE3', 'IDX_AUTO_MJ_FKEY_InboxMessage_ApprovalRequestID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_ApprovalRequestID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '51cf73c6-c3c7-4974-bdbf-1b31d56a5040', ei.[ID], '71FFFC1D-0B80-42B0-B669-67161D14F4F4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_ApprovalRequestID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '87caa768-0c49-4e7c-a3ee-584250ec4a66', '70907986-0493-4DF3-BB58-F475214FABE3', 'IDX_AUTO_MJ_FKEY_InboxMessage_InitiatedByAgentRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_InitiatedByAgentRunID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0f68f771-d6c6-4e87-81c1-515961e15e8b', ei.[ID], 'BD34BD68-AD87-451B-9D97-93B8E22071F5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_InitiatedByAgentRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1ea91a1f-3639-4b63-8b19-fc48470fa558', '70907986-0493-4DF3-BB58-F475214FABE3', 'IDX_AUTO_MJ_FKEY_InboxMessage_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_OwnerUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7e7dec61-76b5-4bf4-a2f4-573ea6b8e647', ei.[ID], '3CE6CB45-1B19-48F8-AEF6-346882134A42', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxMessage_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ce66a9c8-d3cf-4337-8751-d4e0bdf6b92b', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_AUTO_MJ_FKEY_InboxAccount_ChannelTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_ChannelTypeID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5e224338-8d9b-45af-9779-f30dbb4371e3', ei.[ID], '9294FB10-C737-4870-8502-7A5690CB29AD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_ChannelTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b88e09eb-4bcc-413b-a352-ef66bde1f1f1', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_AUTO_MJ_FKEY_InboxAccount_CredentialID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_CredentialID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '89a4dea6-5fa1-4c34-a31d-82d398f350ba', ei.[ID], '102914B4-B328-4B5E-BEC2-7C88D43E65C3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_CredentialID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '21a7c056-8927-4177-82ef-03f79e2d8ea3', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_AUTO_MJ_FKEY_InboxAccount_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_OwnerUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e51b1a42-0428-42b6-bb71-25c144a00574', ei.[ID], '98F01A22-A782-47CB-8D13-BB81BC8910AA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0a63517a-6cec-47e6-a766-157c50014425', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_AUTO_MJ_FKEY_InboxAccount_UserConnectedAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_UserConnectedAccountID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c345f2f1-b765-4305-aa76-7306c6bff168', ei.[ID], '6FF1B96C-CD74-4CDE-8CA3-911EEA60F1F2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxAccount_UserConnectedAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4e3cd637-299f-444b-81ad-ad4b827acc30', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'IDX_AUTO_MJ_FKEY_InboxCategory_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxCategory_OwnerUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1492c687-2d5b-49ac-aa79-db9059d6c9b7', ei.[ID], '6D65DCB5-0FD8-485C-8DF4-CAB30B8719B9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxCategory_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8639b603-15eb-4342-83e1-351ebf5e83eb', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'IDX_AUTO_MJ_FKEY_InboxCategory_ParentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxCategory_ParentID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cc689d0c-9e7d-4d9c-a349-dafcd7b46c33', ei.[ID], 'E879F9F4-7ADC-4CDF-921B-57EAA38AA125', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxCategory_ParentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '3c303f73-28e5-4453-a888-848cfbb96af1', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', 'IDX_AUTO_MJ_FKEY_InboxRule_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxRule_OwnerUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5a3b71dd-6425-4e12-b241-993cf7c14d42', ei.[ID], '2606D26A-D9BC-49EE-80D0-A34D3A226770', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxRule_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '08256a73-7188-411d-96aa-31bb03f5d9ae', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IDX_AUTO_MJ_FKEY_InboxEntityLink_MessageID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_MessageID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4a532881-04e0-455b-9f8b-8e5e9ac37276', ei.[ID], '7719585A-DFB6-4DEA-88D3-CE0F5B652741', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_MessageID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cef61c1c-6d6a-4efb-bb25-8d448e76b014', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IDX_AUTO_MJ_FKEY_InboxEntityLink_PromotionSinkID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_PromotionSinkID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '74339336-e0b5-4668-b385-f23a7a705291', ei.[ID], '21236337-695D-4346-8000-7780684C057A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_PromotionSinkID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ae7a1077-b669-456f-8959-72d98b6f047d', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolvedForUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolvedForUserID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6c02f111-bd5e-4695-a473-cad2b59746e9', ei.[ID], '46FCAD68-4C6A-4239-95A2-5B78598505E4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolvedForUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e386ba5b-646d-4ad8-9438-0cee36690807', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolverID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolverID');

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e14f3e7b-238e-4ab8-8352-d8bcfa185274', ei.[ID], '28BEC94C-49FC-4D74-BE9F-2E44AE8E8619', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_InboxEntityLink_ResolverID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


