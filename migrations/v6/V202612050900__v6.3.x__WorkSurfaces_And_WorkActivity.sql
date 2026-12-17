-- =============================================================================
-- Chief of Staff Workstream E (Wave 9): Work Surfaces & Work Activity
-- (MJ Core — MJ PR #7139 Section 8A)
--
-- 1. WorkSurfaceType (MJ: Work Surface Types):
--    Registry of supported work surfaces (MicrosoftMail, Gmail,
--    MicrosoftCalendar, GoogleCalendar, Slack, TeamsChat). Ships with
--    IsEnabledForOrg = 0 (off by default); admins control org availability
--    only and can never switch following on for another user.
-- 2. UserWorkSurfacePreference (MJ: User Work Surface Preferences):
--    Per-user opt-in, channel selection, direct-message switch, pre-write
--    exclusions, sync cursor, push subscription link, and daily cost cap.
--    All switches start OFF (IsEnabled = 0, IncludeDirectMessages = 0).
--    Protected by owner-only Native DB RLS (sensitive) with zero
--    Developer/Integration grants and DB-layer immutable ownership trigger.
-- 3. WorkActivity (MJ: Work Activities):
--    Observed work-surface activity references and short model summaries ONLY
--    (no raw message body column; IsObservedContent CHECK = 1 so observed
--    content is never treated as owner instruction). Protected by owner-only
--    Native DB RLS (sensitive) with zero admin read path, zero
--    Developer/Integration grants, and DB-layer immutable ownership trigger.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. WorkSurfaceType (Registry of Supported Work Surfaces)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[WorkSurfaceType] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_ID] DEFAULT NEWSEQUENTIALID(),
    [Code] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Name] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Category] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ConnectedAccountProvider] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DriverClass] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SupportsChannelSelection] BIT NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_SupportsChannelSelection] DEFAULT 0,
    [SupportsDirectMessages] BIT NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_SupportsDirectMessages] DEFAULT 0,
    [SupportsPushNotifications] BIT NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_SupportsPushNotifications] DEFAULT 0,
    [IsEnabledForOrg] BIT NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_IsEnabledForOrg] DEFAULT 0,
    [DefaultDailyCostCapUSD] DECIMAL(10, 4) NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_DefaultDailyCostCapUSD] DEFAULT 1.0000,
    [IconClass] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Description] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive] BIT NOT NULL
        CONSTRAINT [DF_WorkSurfaceType_IsActive] DEFAULT 1,
    CONSTRAINT [PK_WorkSurfaceType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_WorkSurfaceType_Code] UNIQUE ([Code]),
    CONSTRAINT [UQ_WorkSurfaceType_Name] UNIQUE ([Name]),
    CONSTRAINT [CK_WorkSurfaceType_Category]
        CHECK ([Category] IN (N'Mail', N'Calendar', N'Chat', N'Space')),
    CONSTRAINT [CK_WorkSurfaceType_ConnectedAccountProvider]
        CHECK ([ConnectedAccountProvider] IS NULL OR [ConnectedAccountProvider] IN (N'Microsoft 365', N'Google', N'Slack', N'Zoom')),
    CONSTRAINT [CK_WorkSurfaceType_DefaultDailyCostCapUSD]
        CHECK ([DefaultDailyCostCapUSD] >= 0)
);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Registry of work surfaces that a user may opt in to follow for Chief of Staff background awareness (Microsoft Mail, Gmail, Microsoft Calendar, Google Calendar, Slack, Teams Chat, and extensible spaces). Ships with IsEnabledForOrg = 0.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Stable code identifying the work surface (for example MicrosoftMail, Gmail, MicrosoftCalendar, GoogleCalendar, Slack, TeamsChat).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'Code';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-readable display name of the work surface.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Broad category of the work surface (Mail, Calendar, Chat, or Space).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'Category';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Matching Provider value in UserConnectedAccount required for this surface (NULL for internal surfaces such as collaboration spaces).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'ConnectedAccountProvider';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'ClassFactory key registered under BaseWorkSurfaceSource implementing change listing, item fetch, and webhook verification.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'DriverClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether users choose specific channels to follow on this surface (true for Slack and Teams Chat).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'SupportsChannelSelection';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this surface offers a separate opt-in toggle for direct messages.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'SupportsDirectMessages';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this surface supports push change notifications through the inbound communication ingress route.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'SupportsPushNotifications';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Administrator availability gate for the organization (default 0 / off). Turning this on makes the surface available for individual opt-in; administrators cannot switch following on for another user.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'IsEnabledForOrg';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Default per-user daily USD cost cap applied when a user opts in to this surface.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'DefaultDailyCostCapUSD';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Font Awesome icon class displayed in UI surfaces.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'IconClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional description of what this work surface observes and its privacy guarantees.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this work surface definition is active in the registry.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkSurfaceType', @level2type=N'COLUMN', @level2name=N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 2. UserWorkSurfacePreference (Owner-Only Opt-In, Exclusions, Cursor & Cap)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserWorkSurfacePreference_ID] DEFAULT NEWSEQUENTIALID(),
    [UserID] UNIQUEIDENTIFIER NOT NULL,
    [WorkSurfaceTypeID] UNIQUEIDENTIFIER NOT NULL,
    [UserConnectedAccountID] UNIQUEIDENTIFIER NULL,
    [IsEnabled] BIT NOT NULL
        CONSTRAINT [DF_UserWorkSurfacePreference_IsEnabled] DEFAULT 0,
    [IncludeDirectMessages] BIT NOT NULL
        CONSTRAINT [DF_UserWorkSurfacePreference_IncludeDirectMessages] DEFAULT 0,
    [SelectedChannelsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ExclusionsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DailyCostCapUSD] DECIMAL(10, 4) NOT NULL
        CONSTRAINT [DF_UserWorkSurfacePreference_DailyCostCapUSD] DEFAULT 1.0000,
    [DailySpendUSD] DECIMAL(10, 4) NOT NULL
        CONSTRAINT [DF_UserWorkSurfacePreference_DailySpendUSD] DEFAULT 0.0000,
    [DailySpendDate] DATE NULL,
    [SyncCursor] NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SubscriptionID] UNIQUEIDENTIFIER NULL,
    [LastSyncedAt] DATETIMEOFFSET NULL,
    [LastError] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_UserWorkSurfacePreference] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_UserWorkSurfacePreference_User_Surface] UNIQUE ([UserID], [WorkSurfaceTypeID]),
    CONSTRAINT [FK_UserWorkSurfacePreference_User]
        FOREIGN KEY ([UserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_UserWorkSurfacePreference_WorkSurfaceType]
        FOREIGN KEY ([WorkSurfaceTypeID]) REFERENCES [${flyway:defaultSchema}].[WorkSurfaceType]([ID]),
    CONSTRAINT [FK_UserWorkSurfacePreference_ConnectedAccount]
        FOREIGN KEY ([UserConnectedAccountID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID]) ON DELETE SET NULL,
    CONSTRAINT [FK_UserWorkSurfacePreference_Subscription]
        FOREIGN KEY ([SubscriptionID]) REFERENCES [${flyway:defaultSchema}].[CommunicationSubscription]([ID]) ON DELETE SET NULL,
    CONSTRAINT [CK_UserWorkSurfacePreference_DailyCostCapUSD]
        CHECK ([DailyCostCapUSD] >= 0),
    CONSTRAINT [CK_UserWorkSurfacePreference_DailySpendUSD]
        CHECK ([DailySpendUSD] >= 0)
);
GO

CREATE NONCLUSTERED INDEX [IDX_UserWorkSurfacePreference_User_Enabled]
    ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserID], [IsEnabled]);
GO

CREATE NONCLUSTERED INDEX [IDX_UserWorkSurfacePreference_ConnectedAccount]
    ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserConnectedAccountID])
    WHERE [UserConnectedAccountID] IS NOT NULL;
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Per-user opt-in preferences, channel selection, exclusions, sync cursor, subscription pointer, and daily cost cap for each work surface. Protected by owner-only Native DB RLS; administrators cannot enable following for another user.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Owning MemberJunction user (immutable after creation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'UserID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Work surface type configured by this preference row (immutable after creation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'WorkSurfaceTypeID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional UserConnectedAccount owned by UserID backing this surface.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'UserConnectedAccountID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether the user has opted in to background following on this surface (always starts 0 / off). Turning off deletes subscriptions and recorded activity rows.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'IsEnabled';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Separate opt-in toggle for direct messages on chat surfaces (always starts 0 / off).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'IncludeDirectMessages';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON array of user-selected channels ({id, name}) for chat surfaces.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'SelectedChannelsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON exclusion rules (senders, domains, channels, folders, labels, sensitivityLabels, excludePrivateEvents) honored strictly before any WorkActivity row is written.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'ExclusionsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Per-user daily USD spend ceiling for background summarization and attention passes on this surface.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'DailyCostCapUSD';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed USD spend accumulated on DailySpendDate.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'DailySpendUSD';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed UTC calendar date corresponding to DailySpendUSD.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'DailySpendDate';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed delta token, history ID, or timestamp cursor for incremental change sync.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'SyncCursor';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed CommunicationSubscription record for push change notifications.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'SubscriptionID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed timestamp of the most recent completed sync pass.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'LastSyncedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-managed non-secret error message from the most recent failed sync attempt.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserWorkSurfacePreference', @level2type=N'COLUMN', @level2name=N'LastError';
GO

-- -----------------------------------------------------------------------------
-- 3. WorkActivity (Owner-Only Observed Activity References & Summaries Only)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[WorkActivity] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_WorkActivity_ID] DEFAULT NEWSEQUENTIALID(),
    [OwnerUserID] UNIQUEIDENTIFIER NOT NULL,
    [WorkSurfaceTypeID] UNIQUEIDENTIFIER NOT NULL,
    [UserConnectedAccountID] UNIQUEIDENTIFIER NULL,
    [ActivityKind] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ExternalItemKey] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ExternalThreadKey] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ChannelOrFolderKey] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SubjectOrTitle] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Summary] NVARCHAR(2000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ParticipantsJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [OccurredAt] DATETIMEOFFSET NOT NULL,
    [DeepLinkURL] NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SourceEntityID] UNIQUEIDENTIFIER NULL,
    [SourceRecordID] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SensitivityLabel] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsObservedContent] BIT NOT NULL
        CONSTRAINT [DF_WorkActivity_IsObservedContent] DEFAULT 1,
    [AttentionStatus] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_WorkActivity_AttentionStatus] DEFAULT N'Pending',
    [SurfacedAt] DATETIMEOFFSET NULL,
    [ConversationDetailID] UNIQUEIDENTIFIER NULL,
    CONSTRAINT [PK_WorkActivity] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_WorkActivity_Owner_Surface_ExternalKey] UNIQUE ([OwnerUserID], [WorkSurfaceTypeID], [ExternalItemKey]),
    CONSTRAINT [FK_WorkActivity_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_WorkActivity_WorkSurfaceType]
        FOREIGN KEY ([WorkSurfaceTypeID]) REFERENCES [${flyway:defaultSchema}].[WorkSurfaceType]([ID]),
    CONSTRAINT [FK_WorkActivity_ConnectedAccount]
        FOREIGN KEY ([UserConnectedAccountID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID]) ON DELETE SET NULL,
    CONSTRAINT [FK_WorkActivity_SourceEntity]
        FOREIGN KEY ([SourceEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_WorkActivity_ConversationDetail]
        FOREIGN KEY ([ConversationDetailID]) REFERENCES [${flyway:defaultSchema}].[ConversationDetail]([ID]) ON DELETE SET NULL,
    CONSTRAINT [CK_WorkActivity_ActivityKind]
        CHECK ([ActivityKind] IN (N'Email', N'Calendar Event', N'Chat Message', N'Direct Message', N'Mention', N'Space Update', N'Approval Request')),
    CONSTRAINT [CK_WorkActivity_IsObservedContent]
        CHECK ([IsObservedContent] = 1),
    CONSTRAINT [CK_WorkActivity_AttentionStatus]
        CHECK ([AttentionStatus] IN (N'Pending', N'Reviewed', N'Surfaced', N'Dismissed', N'Skipped Cap')),
    CONSTRAINT [CK_WorkActivity_SourcePair]
        CHECK (([SourceEntityID] IS NULL AND [SourceRecordID] IS NULL) OR ([SourceEntityID] IS NOT NULL AND [SourceRecordID] IS NOT NULL))
);
GO

CREATE NONCLUSTERED INDEX [IDX_WorkActivity_Owner_Status_OccurredAt]
    ON [${flyway:defaultSchema}].[WorkActivity] ([OwnerUserID], [AttentionStatus], [OccurredAt] DESC);
GO

CREATE NONCLUSTERED INDEX [IDX_WorkActivity_Owner_Surface_OccurredAt]
    ON [${flyway:defaultSchema}].[WorkActivity] ([OwnerUserID], [WorkSurfaceTypeID], [OccurredAt] DESC);
GO

CREATE NONCLUSTERED INDEX [IDX_WorkActivity_ConnectedAccount]
    ON [${flyway:defaultSchema}].[WorkActivity] ([UserConnectedAccountID])
    WHERE [UserConnectedAccountID] IS NOT NULL;
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Observed work-surface activity references and short model summaries only (never stores raw message bodies). Protected by owner-only Native DB RLS with zero administrator read path and zero unfiltered role grants.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Owning MemberJunction user (strictly owner-only read; immutable after creation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'OwnerUserID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'WorkSurfaceType that produced this activity row (immutable after creation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'WorkSurfaceTypeID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional UserConnectedAccount through which this item was observed (deleted on account disconnect).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'UserConnectedAccountID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Category of observed activity (Email, Calendar Event, Chat Message, Direct Message, Mention, Space Update, or Approval Request).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ActivityKind';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provider-unique item identifier used for idempotent deduplication (immutable after creation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ExternalItemKey';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional provider conversation or thread key grouping related activity items.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ExternalThreadKey';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional channel, folder, calendar, or label key where this item originated.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ChannelOrFolderKey';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Subject line, calendar event title, or short headline of the observed item.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'SubjectOrTitle';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Short model-written summary of the observed item (raw message bodies are never stored).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'Summary';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON array of participant objects ({name, address, role}) associated with the observed item.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ParticipantsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp when the observed item occurred on the source surface.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'OccurredAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'HTTPS deep link back to the source item on the external platform.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'DeepLinkURL';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional polymorphic source Entity ID when the activity references an internal MJ record.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'SourceEntityID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional polymorphic source record primary key string paired with SourceEntityID.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'SourceRecordID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional sensitivity or confidentiality label reported by the source platform.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'SensitivityLabel';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Always 1 (enforced by CHECK constraint): marks this row as observed untrusted content, never an instruction from the owner.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'IsObservedContent';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Attention-pass processing state (Pending, Reviewed, Surfaced, Dismissed, or Skipped Cap).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'AttentionStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp when the attention pass surfaced this item in the owner''s home thread.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'SurfacedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional home-thread ConversationDetail row posted when this activity was surfaced.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'WorkActivity', @level2type=N'COLUMN', @level2name=N'ConversationDetailID';
GO

-- -----------------------------------------------------------------------------
-- 4. DB-Layer Immutable Ownership Triggers (3VL-Safe)
-- -----------------------------------------------------------------------------
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserWorkSurfacePreference_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserWorkSurfacePreference]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([UserID]) OR UPDATE([WorkSurfaceTypeID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE i.[UserID] <> d.[UserID]
           OR i.[WorkSurfaceTypeID] <> d.[WorkSurfaceTypeID]
    )
    BEGIN
        THROW 51003, N'Immutable ownership columns (UserID, WorkSurfaceTypeID) on UserWorkSurfacePreference cannot be modified.', 1;
    END
END
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgWorkActivity_ImmutableOwnership]
ON [${flyway:defaultSchema}].[WorkActivity]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([OwnerUserID]) OR UPDATE([WorkSurfaceTypeID]) OR UPDATE([ExternalItemKey])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE i.[OwnerUserID] <> d.[OwnerUserID]
           OR i.[WorkSurfaceTypeID] <> d.[WorkSurfaceTypeID]
           OR i.[ExternalItemKey] <> d.[ExternalItemKey]
    )
    BEGIN
        THROW 51004, N'Immutable ownership or identity columns (OwnerUserID, WorkSurfaceTypeID, ExternalItemKey) on WorkActivity cannot be modified.', 1;
    END
END
GO

-- =============================================================================
-- Update spDeleteEntityWithCoreDependencies for WorkActivity.SourceEntityID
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
      (N'EntityFormOverride.EntityID'), (N'EntityIndex.EntityID'), (N'EntityOrganicKey.EntityID'),
      (N'EntityOrganicKeyRelatedEntity.RelatedEntityID'), (N'EntityPermission.EntityID'),
      (N'EntityRecordDocument.EntityID'), (N'EntityRelationship.EntityID'),
      (N'EntityRelationship.RelatedEntityID'), (N'EntitySetting.EntityID'),
      (N'EntityUniqueKey.EntityID'), (N'FeatureValue.EntityID'), (N'FieldSuggestion.EvidenceEntityID'),
      (N'FileEntityRecordLink.EntityID'), (N'FormChromeRule.EntityID'),
      (N'FormChromeRule.RelatedEntityID'), (N'GeneratedCode.LinkedEntityID'),
      (N'GraphEdge.SourceEntityID'), (N'GraphEdge.TargetEntityID'), (N'GraphEdgeTypeEndpoint.EntityID'),
      (N'GraphLink.EntityID'),
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InteractionLink.EntityID'),
      (N'List.EntityID'), (N'MaterializedResult.GeneratedEntityID'),
      (N'MaterializedResult.SourceEntityID'), (N'MLModelScoringBinding.TargetEntityID'),
      (N'MLScoringRun.ScopeEntityID'), (N'MLTrainingPipeline.TargetEntityID'),
      (N'NotetakerSession.HostEntityID'), (N'NotetakerSessionParticipant.ParticipantEntityID'), (N'NotetakerType.TargetEntityID'), (N'ProcessRunDetail.EntityID'), (N'ProcessRun.EntityID'),
      (N'QueryEntity.EntityID'), (N'QueryField.SourceEntityID'),
      (N'RecommendationItem.DestinationEntityID'), (N'Recommendation.SourceEntityID'),
      (N'RecordArtifact.EntityID'),
      (N'RecordChange.EntityID'), (N'RecordCloneLogItem.EntityID'), (N'RecordCloneLog.RootEntityID'),
      (N'RecordGeoCode.EntityID'), (N'RecordLink.SourceEntityID'), (N'RecordLink.TargetEntityID'),
      (N'RecordMergeLog.EntityID'), (N'RecordProcess.EntityID'), (N'RecordProcessWatermark.EntityID'),
      (N'ResourceType.CategoryEntityID'), (N'ResourceType.EntityID'),
      (N'RubricEvaluation.ContextEntityID'), (N'RubricEvaluation.SubjectEntityID'),
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
      (N'ScopedPromptPart.PrimaryScopeEntityID'), (N'SearchScopeEntity.EntityID'),
      (N'SignatureRequest.EntityID'), (N'SystemEvent.EntityID'), (N'TaggedItem.EntityID'),
      (N'TagScope.ScopeEntityID'), (N'TemplateParam.EntityID'), (N'TestRun.TargetLogEntityID'),
      (N'Transcript.HostEntityID'), (N'TranscriptSegment.SpeakerEntityID'),
      (N'UserApplicationEntity.EntityID'), (N'UserFavorite.EntityID'), (N'User.LinkedEntityID'),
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

    -- ── Nullable references to this entity: cleared, the rows survive ──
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
    DELETE FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordGeoCode] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordLink] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SearchScopeEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TaggedItem] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TagScope] WHERE [ScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserFavorite] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserRecordLog] WHERE [EntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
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



















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================
/* SQL generated to create new entity MJ: Work Surface Types */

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
         'd51bb773-621f-4c0b-a945-0b284f9d2055',
         'MJ: Work Surface Types',
         'Work Surface Types',
         'Registry of work surfaces that a user may opt in to follow for Chief of Staff background awareness (Microsoft Mail, Gmail, Microsoft Calendar, Google Calendar, Slack, Teams Chat, and extensible spaces). Ships with IsEnabledForOrg = 0.',
         NULL,
         'WorkSurfaceType',
         'vwWorkSurfaceTypes',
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

/* SQL generated to add entity MJ: Work Surface Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'd51bb773-621f-4c0b-a945-0b284f9d2055', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Work Surface Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Work Surface Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Work Surface Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d51bb773-621f-4c0b-a945-0b284f9d2055' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: User Work Surface Preferences */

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
         'fe0748ad-ce46-4b79-aaac-bd39b752f581',
         'MJ: User Work Surface Preferences',
         'User Work Surface Preferences',
         'Per-user opt-in preferences, channel selection, exclusions, sync cursor, subscription pointer, and daily cost cap for each work surface. Protected by owner-only Native DB RLS; administrators cannot enable following for another user.',
         NULL,
         'UserWorkSurfacePreference',
         'vwUserWorkSurfacePreferences',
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

/* SQL generated to add entity MJ: User Work Surface Preferences to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'fe0748ad-ce46-4b79-aaac-bd39b752f581', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Work Surface Preferences for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Work Surface Preferences for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Work Surface Preferences for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fe0748ad-ce46-4b79-aaac-bd39b752f581' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Work Activities */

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
         'c3438c1a-e6c6-44d2-8b6b-c121681388a2',
         'MJ: Work Activities',
         'Work Activities',
         'Observed work-surface activity references and short model summaries only (never stores raw message bodies). Protected by owner-only Native DB RLS with zero administrator read path and zero unfiltered role grants.',
         NULL,
         'WorkActivity',
         'vwWorkActivities',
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

/* SQL generated to add entity MJ: Work Activities to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'c3438c1a-e6c6-44d2-8b6b-c121681388a2', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Work Activities for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Work Activities for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Work Activities for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('c3438c1a-e6c6-44d2-8b6b-c121681388a2' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
UPDATE [${flyway:defaultSchema}].[WorkSurfaceType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ADD CONSTRAINT [DF___mj_WorkSurfaceType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
UPDATE [${flyway:defaultSchema}].[WorkSurfaceType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkSurfaceType */
ALTER TABLE [${flyway:defaultSchema}].[WorkSurfaceType] ADD CONSTRAINT [DF___mj_WorkSurfaceType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
UPDATE [${flyway:defaultSchema}].[UserWorkSurfacePreference] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ADD CONSTRAINT [DF___mj_UserWorkSurfacePreference___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
UPDATE [${flyway:defaultSchema}].[UserWorkSurfacePreference] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserWorkSurfacePreference */
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference] ADD CONSTRAINT [DF___mj_UserWorkSurfacePreference___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkActivity */
UPDATE [${flyway:defaultSchema}].[WorkActivity] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ADD CONSTRAINT [DF___mj_WorkActivity___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkActivity */
UPDATE [${flyway:defaultSchema}].[WorkActivity] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.WorkActivity */
ALTER TABLE [${flyway:defaultSchema}].[WorkActivity] ADD CONSTRAINT [DF___mj_WorkActivity___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 55 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd06111f4-03cc-47cf-b4ba-6eef8aed101d' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd06111f4-03cc-47cf-b4ba-6eef8aed101d',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3dececd5-55c1-44c4-8616-107c7f7f6ca2' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'Code')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3dececd5-55c1-44c4-8616-107c7f7f6ca2',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'Code',
            'Code',
            'Stable code identifying the work surface (for example MicrosoftMail, Gmail, MicrosoftCalendar, GoogleCalendar, Slack, TeamsChat).',
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '86683995-7ebd-42b0-b9c1-dac72ff1f84c' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'Name')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '86683995-7ebd-42b0-b9c1-dac72ff1f84c',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'Name',
            'Name',
            'Human-readable display name of the work surface.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a4d88cb3-a0ea-4326-8e04-760c4caaa0e1' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'Category')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a4d88cb3-a0ea-4326-8e04-760c4caaa0e1',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'Category',
            'Category',
            'Broad category of the work surface (Mail, Calendar, Chat, or Space).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2b81fbab-4a43-42a0-b9de-4829e44566b7' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'ConnectedAccountProvider')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '2b81fbab-4a43-42a0-b9de-4829e44566b7',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'ConnectedAccountProvider',
            'Connected Account Provider',
            'Matching Provider value in UserConnectedAccount required for this surface (NULL for internal surfaces such as collaboration spaces).',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ac754997-ad2b-4d62-bc42-a726c87832ca' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'DriverClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ac754997-ad2b-4d62-bc42-a726c87832ca',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'DriverClass',
            'Driver Class',
            'ClassFactory key registered under BaseWorkSurfaceSource implementing change listing, item fetch, and webhook verification.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e9ccd3c4-923e-40cc-9164-54fa828c9e86' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'SupportsChannelSelection')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e9ccd3c4-923e-40cc-9164-54fa828c9e86',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'SupportsChannelSelection',
            'Supports Channel Selection',
            'Whether users choose specific channels to follow on this surface (true for Slack and Teams Chat).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b42e570d-2d09-4439-a802-37a343a3b74b' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'SupportsDirectMessages')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b42e570d-2d09-4439-a802-37a343a3b74b',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'SupportsDirectMessages',
            'Supports Direct Messages',
            'Whether this surface offers a separate opt-in toggle for direct messages.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd300161f-4667-4a6b-8706-276b00bdd0b0' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'SupportsPushNotifications')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd300161f-4667-4a6b-8706-276b00bdd0b0',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'SupportsPushNotifications',
            'Supports Push Notifications',
            'Whether this surface supports push change notifications through the inbound communication ingress route.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22ae0440-6023-4725-b35f-dbde64777276' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'IsEnabledForOrg')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '22ae0440-6023-4725-b35f-dbde64777276',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'IsEnabledForOrg',
            'Is Enabled For Org',
            'Administrator availability gate for the organization (default 0 / off). Turning this on makes the surface available for individual opt-in; administrators cannot switch following on for another user.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f731768f-aaf4-4dcf-84ac-c05d99f581fb' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'DefaultDailyCostCapUSD')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f731768f-aaf4-4dcf-84ac-c05d99f581fb',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'DefaultDailyCostCapUSD',
            'Default Daily Cost Cap USD',
            'Default per-user daily USD cost cap applied when a user opts in to this surface.',
            'decimal',
            9,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6a7b09c-5a61-486f-b0bb-9ef47fc73886' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'IconClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b6a7b09c-5a61-486f-b0bb-9ef47fc73886',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'IconClass',
            'Icon Class',
            'Font Awesome icon class displayed in UI surfaces.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'af226d91-2f7c-49a7-aba3-35df80ca5139' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'Description')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'af226d91-2f7c-49a7-aba3-35df80ca5139',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'Description',
            'Description',
            'Optional description of what this work surface observes and its privacy guarantees.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1215529b-eae5-4484-a1ac-1c2eca217003' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = 'IsActive')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '1215529b-eae5-4484-a1ac-1c2eca217003',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
            'IsActive',
            'Is Active',
            'Whether this work surface definition is active in the registry.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd0a00031-27f2-4a0e-84a7-02ef029e3c3e' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd0a00031-27f2-4a0e-84a7-02ef029e3c3e',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a96f92d9-7d68-4998-8937-b6c7cf5ab014' OR (EntityID = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a96f92d9-7d68-4998-8937-b6c7cf5ab014',
            'D51BB773-621F-4C0B-A945-0B284F9D2055', -- Entity: MJ: Work Surface Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f9f08a68-c7a4-4a84-ab63-17ecfa95aef3' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f9f08a68-c7a4-4a84-ab63-17ecfa95aef3',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '985319fd-08a4-4fcd-840a-e26ffd28ad58' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'UserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '985319fd-08a4-4fcd-840a-e26ffd28ad58',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'UserID',
            'User ID',
            'Owning MemberJunction user (immutable after creation).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f08fff39-7950-42ae-a8a9-211882a8e4ec' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'WorkSurfaceTypeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f08fff39-7950-42ae-a8a9-211882a8e4ec',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'WorkSurfaceTypeID',
            'Work Surface Type ID',
            'Work surface type configured by this preference row (immutable after creation).',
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
            'D51BB773-621F-4C0B-A945-0B284F9D2055',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'da2c9ecb-caa9-4928-be8b-0e15c760434b' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'UserConnectedAccountID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'da2c9ecb-caa9-4928-be8b-0e15c760434b',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'UserConnectedAccountID',
            'User Connected Account ID',
            'Optional UserConnectedAccount owned by UserID backing this surface.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f382c0a8-94db-4ebd-af6b-d69c6807a355' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'IsEnabled')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f382c0a8-94db-4ebd-af6b-d69c6807a355',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'IsEnabled',
            'Is Enabled',
            'Whether the user has opted in to background following on this surface (always starts 0 / off). Turning off deletes subscriptions and recorded activity rows.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '790481b3-cc5d-465e-89a9-dafc5fcce08a' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'IncludeDirectMessages')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '790481b3-cc5d-465e-89a9-dafc5fcce08a',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'IncludeDirectMessages',
            'Include Direct Messages',
            'Separate opt-in toggle for direct messages on chat surfaces (always starts 0 / off).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3c51229d-d123-401c-8c13-104ff197962d' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'SelectedChannelsJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3c51229d-d123-401c-8c13-104ff197962d',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'SelectedChannelsJSON',
            'Selected Channels JSON',
            'JSON array of user-selected channels ({id, name}) for chat surfaces.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '26f19406-710e-454d-9d2d-9eec6f6d1cf8' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'ExclusionsJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '26f19406-710e-454d-9d2d-9eec6f6d1cf8',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'ExclusionsJSON',
            'Exclusions JSON',
            'JSON exclusion rules (senders, domains, channels, folders, labels, sensitivityLabels, excludePrivateEvents) honored strictly before any WorkActivity row is written.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4091e6a4-c6e5-4096-b67a-b3d6775f284e' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'DailyCostCapUSD')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4091e6a4-c6e5-4096-b67a-b3d6775f284e',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'DailyCostCapUSD',
            'Daily Cost Cap USD',
            'Per-user daily USD spend ceiling for background summarization and attention passes on this surface.',
            'decimal',
            9,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0e9419fe-3515-4ff2-8207-6c2e17f68531' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'DailySpendUSD')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0e9419fe-3515-4ff2-8207-6c2e17f68531',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'DailySpendUSD',
            'Daily Spend USD',
            'Server-managed USD spend accumulated on DailySpendDate.',
            'decimal',
            9,
            10,
            4,
            0,
            '(0.0000)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b7e82c19-cdad-429f-bc28-0292b89012fc' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'DailySpendDate')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b7e82c19-cdad-429f-bc28-0292b89012fc',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'DailySpendDate',
            'Daily Spend Date',
            'Server-managed UTC calendar date corresponding to DailySpendUSD.',
            'date',
            3,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '77de2e25-6dae-47b5-8983-1251d46a6e9d' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'SyncCursor')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '77de2e25-6dae-47b5-8983-1251d46a6e9d',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'SyncCursor',
            'Sync Cursor',
            'Server-managed delta token, history ID, or timestamp cursor for incremental change sync.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '240e6c41-f7b7-4e3a-b347-dc8d0a7f1aa8' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'SubscriptionID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '240e6c41-f7b7-4e3a-b347-dc8d0a7f1aa8',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'SubscriptionID',
            'Subscription ID',
            'Server-managed CommunicationSubscription record for push change notifications.',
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
            '4715579F-256B-4808-B008-86BD182C5C3A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '16254f77-4f18-4180-b7f0-ec63ff62fca2' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'LastSyncedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '16254f77-4f18-4180-b7f0-ec63ff62fca2',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'LastSyncedAt',
            'Last Synced At',
            'Server-managed timestamp of the most recent completed sync pass.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b239a300-dcd5-473d-ad90-cc836f222240' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'LastError')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b239a300-dcd5-473d-ad90-cc836f222240',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'LastError',
            'Last Error',
            'Server-managed non-secret error message from the most recent failed sync attempt.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a67af6ed-d914-49ef-86b3-52f18058f2ef' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a67af6ed-d914-49ef-86b3-52f18058f2ef',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c45d5ee-b6f2-4dc8-b425-c88d253c64d8' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8c45d5ee-b6f2-4dc8-b425-c88d253c64d8',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0201e815-37a3-43db-b39f-d2578bd43bff' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0201e815-37a3-43db-b39f-d2578bd43bff',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '67bb3894-4d04-4ca2-86aa-0a2a20bba34d' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'OwnerUserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '67bb3894-4d04-4ca2-86aa-0a2a20bba34d',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'OwnerUserID',
            'Owner User ID',
            'Owning MemberJunction user (strictly owner-only read; immutable after creation).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8da1782f-3ee9-45fa-b218-03c76c9408b3' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'WorkSurfaceTypeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8da1782f-3ee9-45fa-b218-03c76c9408b3',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'WorkSurfaceTypeID',
            'Work Surface Type ID',
            'WorkSurfaceType that produced this activity row (immutable after creation).',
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
            'D51BB773-621F-4C0B-A945-0B284F9D2055',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9c0f8fdb-3954-412f-9197-e42120a91e00' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'UserConnectedAccountID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9c0f8fdb-3954-412f-9197-e42120a91e00',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'UserConnectedAccountID',
            'User Connected Account ID',
            'Optional UserConnectedAccount through which this item was observed (deleted on account disconnect).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6a75cba9-e795-4a69-8953-d933b6ff81d3' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ActivityKind')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6a75cba9-e795-4a69-8953-d933b6ff81d3',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ActivityKind',
            'Activity Kind',
            'Category of observed activity (Email, Calendar Event, Chat Message, Direct Message, Mention, Space Update, or Approval Request).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7195de98-228e-46ad-a9e6-e0ab2223a1e9' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ExternalItemKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7195de98-228e-46ad-a9e6-e0ab2223a1e9',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ExternalItemKey',
            'External Item Key',
            'Provider-unique item identifier used for idempotent deduplication (immutable after creation).',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f8525026-cc1a-48bd-a334-6108a822c0f9' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ExternalThreadKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f8525026-cc1a-48bd-a334-6108a822c0f9',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ExternalThreadKey',
            'External Thread Key',
            'Optional provider conversation or thread key grouping related activity items.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b840db1f-6a39-42c8-aa0a-eda062e4bc8c' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ChannelOrFolderKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b840db1f-6a39-42c8-aa0a-eda062e4bc8c',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ChannelOrFolderKey',
            'Channel Or Folder Key',
            'Optional channel, folder, calendar, or label key where this item originated.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ab14bdf6-65bd-4911-9117-121e2cd64a39' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SubjectOrTitle')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ab14bdf6-65bd-4911-9117-121e2cd64a39',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SubjectOrTitle',
            'Subject Or Title',
            'Subject line, calendar event title, or short headline of the observed item.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bdf4ab81-5449-4712-969f-7dd9fdab9640' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'Summary')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bdf4ab81-5449-4712-969f-7dd9fdab9640',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'Summary',
            'Summary',
            'Short model-written summary of the observed item (raw message bodies are never stored).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '59541d63-e4cf-4c86-9e23-10510b00f944' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ParticipantsJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '59541d63-e4cf-4c86-9e23-10510b00f944',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ParticipantsJSON',
            'Participants JSON',
            'JSON array of participant objects ({name, address, role}) associated with the observed item.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '72ac9fdb-bf12-4c38-8306-ee580eb57d91' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'OccurredAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '72ac9fdb-bf12-4c38-8306-ee580eb57d91',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'OccurredAt',
            'Occurred At',
            'Timestamp when the observed item occurred on the source surface.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '66cafec2-226b-496d-933e-bfc38c4d1f46' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'DeepLinkURL')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '66cafec2-226b-496d-933e-bfc38c4d1f46',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'DeepLinkURL',
            'Deep Link URL',
            'HTTPS deep link back to the source item on the external platform.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '605142c9-f995-419c-b235-e17980906f83' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SourceEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '605142c9-f995-419c-b235-e17980906f83',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SourceEntityID',
            'Source Entity ID',
            'Optional polymorphic source Entity ID when the activity references an internal MJ record.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b8781903-caae-432c-9887-c6051270961f' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SourceRecordID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b8781903-caae-432c-9887-c6051270961f',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SourceRecordID',
            'Source Record ID',
            'Optional polymorphic source record primary key string paired with SourceEntityID.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0376603b-5724-4d1e-a042-72c87d172a39' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SensitivityLabel')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0376603b-5724-4d1e-a042-72c87d172a39',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SensitivityLabel',
            'Sensitivity Label',
            'Optional sensitivity or confidentiality label reported by the source platform.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a725de8f-a452-4282-85f8-937fb1622f06' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'IsObservedContent')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a725de8f-a452-4282-85f8-937fb1622f06',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'IsObservedContent',
            'Is Observed Content',
            'Always 1 (enforced by CHECK constraint): marks this row as observed untrusted content, never an instruction from the owner.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0e09730a-2254-4418-97bc-c97d1ce36d02' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'AttentionStatus')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0e09730a-2254-4418-97bc-c97d1ce36d02',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'AttentionStatus',
            'Attention Status',
            'Attention-pass processing state (Pending, Reviewed, Surfaced, Dismissed, or Skipped Cap).',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '995e7bcb-800c-4f02-9a32-592712963bcc' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SurfacedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '995e7bcb-800c-4f02-9a32-592712963bcc',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SurfacedAt',
            'Surfaced At',
            'Timestamp when the attention pass surfaced this item in the owner''s home thread.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7b15a6d5-a0f7-4cb4-bdf4-9fb79f63ebfd' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ConversationDetailID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7b15a6d5-a0f7-4cb4-bdf4-9fb79f63ebfd',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ConversationDetailID',
            'Conversation Detail ID',
            'Optional home-thread ConversationDetail row posted when this activity was surfaced.',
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
            '12248F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '42b9a8b2-221f-4e8a-ab1c-cf4a61d3022e' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '42b9a8b2-221f-4e8a-ab1c-cf4a61d3022e',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb4171f0-6e65-4aef-96a4-fba3a25695de' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fb4171f0-6e65-4aef-96a4-fba3a25695de',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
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

/* SQL text to sync entity unique keys (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('044a88cf-6965-44d4-b23d-e0b1574c93d6', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'UQ_WorkActivity_Owner_Surface_ExternalKey', 'OwnerUserID,WorkSurfaceTypeID,ExternalItemKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d2c5fa2c-183c-4346-868c-fe7cd84aa554', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'UQ_WorkSurfaceType_Code', 'Code', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('e03395ca-9835-4178-8dfc-ba59131ba4e6', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'UQ_WorkSurfaceType_Name', 'Name', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('1a386d3b-3750-4281-b11d-bf1dddab84d6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'UQ_UserWorkSurfacePreference_User_Surface', 'UserID,WorkSurfaceTypeID', NULL);

/* SQL text to sync entity indexes (12 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a7ae3def-bf55-4b78-9f33-7bcd136dc58b', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_WorkActivity_ConnectedAccount', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([UserConnectedAccountID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_WorkActivity_ConnectedAccount');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c4582e94-07b1-42e0-b8d9-dd67d5251f50', ei.[ID], '9C0F8FDB-3954-412F-9197-E42120A91E00', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_ConnectedAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7cb371b3-bc97-4b7f-963f-ce61de963bb0', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_WorkActivity_Owner_Status_OccurredAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_WorkActivity_Owner_Status_OccurredAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '80bcc4a5-e64c-47f6-b0b3-f0ce2101a5fe', ei.[ID], '67BB3894-4D04-4CA2-86AA-0A2A20BBA34D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Status_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8f8d9826-6fe9-4f08-b9eb-d5aaca01d913', ei.[ID], '0E09730A-2254-4418-97BC-C97D1CE36D02', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Status_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '252b8861-e704-4f33-b69d-71c5e667837b', ei.[ID], '72AC9FDB-BF12-4C38-8306-EE580EB57D91', NULL, 3, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Status_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bc4ac662-b06a-448f-840a-90c782417d1d', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_WorkActivity_Owner_Surface_OccurredAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_WorkActivity_Owner_Surface_OccurredAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '78e2c0b8-6c7c-4df4-af3b-a97df7463db5', ei.[ID], '67BB3894-4D04-4CA2-86AA-0A2A20BBA34D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Surface_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e29f6db4-1b65-407b-b0a0-93e66290dd3c', ei.[ID], '8DA1782F-3EE9-45FA-B218-03C76C9408B3', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Surface_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd744e392-6a43-4336-99a1-aa5e94fc5746', ei.[ID], '72AC9FDB-BF12-4C38-8306-EE580EB57D91', NULL, 3, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_WorkActivity_Owner_Surface_OccurredAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0cb06645-29f8-4d18-a7ec-ff1270324c5e', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'PK_WorkActivity', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'PK_WorkActivity');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '71afbcda-22b3-46c8-a9c2-91b2331242c2', ei.[ID], '0201E815-37A3-43DB-B39F-D2578BD43BFF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'PK_WorkActivity' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ebb11af6-6fd7-4ceb-9f14-3bb889415aa2', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'UQ_WorkActivity_Owner_Surface_ExternalKey', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'UQ_WorkActivity_Owner_Surface_ExternalKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3a93da26-4c5e-4930-b04f-1bba220c2f61', ei.[ID], '67BB3894-4D04-4CA2-86AA-0A2A20BBA34D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'UQ_WorkActivity_Owner_Surface_ExternalKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bbb0e4c0-1e2c-45e9-9808-5c8956620015', ei.[ID], '8DA1782F-3EE9-45FA-B218-03C76C9408B3', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'UQ_WorkActivity_Owner_Surface_ExternalKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '086c199f-4151-4048-8bd4-e98e47baf71b', ei.[ID], '7195DE98-228E-46AD-A9E6-E0AB2223A1E9', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'UQ_WorkActivity_Owner_Surface_ExternalKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '99b21fbe-c1f4-415d-a422-58a3c2cd96c6', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'PK_WorkSurfaceType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND existing.[Name] = 'PK_WorkSurfaceType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e19c56ad-2e94-45f8-87b1-3a4baf8f7f21', ei.[ID], 'D06111F4-03CC-47CF-B4BA-6EEF8AED101D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND ei.[Name] = 'PK_WorkSurfaceType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd0c5a13d-0bc2-485d-9574-ba156b9523f4', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'UQ_WorkSurfaceType_Code', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND existing.[Name] = 'UQ_WorkSurfaceType_Code');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '67922f68-e299-4d0c-97c6-79e0c4908f31', ei.[ID], '3DECECD5-55C1-44C4-8616-107C7F7F6CA2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND ei.[Name] = 'UQ_WorkSurfaceType_Code' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2ab41ad5-3093-4361-bed2-a2706a40a5e3', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'UQ_WorkSurfaceType_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND existing.[Name] = 'UQ_WorkSurfaceType_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8a4d1d98-103c-486c-9e71-6a7ec6f0bf44', ei.[ID], '86683995-7EBD-42B0-B9C1-DAC72FF1F84C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND ei.[Name] = 'UQ_WorkSurfaceType_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7be4e2a0-403e-4026-a028-ec890e4f0404', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_UserWorkSurfacePreference_ConnectedAccount', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([UserConnectedAccountID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_UserWorkSurfacePreference_ConnectedAccount');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7bbe9107-be0a-40fc-939c-26f67a45212e', ei.[ID], 'DA2C9ECB-CAA9-4928-BE8B-0E15C760434B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_UserWorkSurfacePreference_ConnectedAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bafc8e98-c542-445f-bb53-588bcddee41a', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_UserWorkSurfacePreference_User_Enabled', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_UserWorkSurfacePreference_User_Enabled');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5906f5ff-4606-452f-8ec2-64c01c8cac86', ei.[ID], '985319FD-08A4-4FCD-840A-E26FFD28AD58', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_UserWorkSurfacePreference_User_Enabled' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bdec2407-16b8-42ad-a323-cf681314560b', ei.[ID], 'F382C0A8-94DB-4EBD-AF6B-D69C6807A355', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_UserWorkSurfacePreference_User_Enabled' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '77ad9ed4-539c-40bd-8af2-f367696f0ed6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'PK_UserWorkSurfacePreference', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'PK_UserWorkSurfacePreference');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d15b326-d3b6-4d4f-80c6-2faf301fde51', ei.[ID], 'F9F08A68-C7A4-4A84-AB63-17ECFA95AEF3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'PK_UserWorkSurfacePreference' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8bbcec14-2475-4685-8661-cf3cb56a5b65', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'UQ_UserWorkSurfacePreference_User_Surface', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'UQ_UserWorkSurfacePreference_User_Surface');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '61e2844e-8106-4cd7-aac5-6bac176c976e', ei.[ID], '985319FD-08A4-4FCD-840A-E26FFD28AD58', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'UQ_UserWorkSurfacePreference_User_Surface' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3a7805d6-785b-4228-87cd-b7fdbe8a1259', ei.[ID], 'F08FFF39-7950-42AE-A8A9-211882A8E4EC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'UQ_UserWorkSurfacePreference_User_Surface' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

/* SQL text to sync 4 entity field value row(s) for entity field ID A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ec8e7a90-8019-4ca0-99c8-4b140a7cb5af', 'A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1', 1, 'Calendar', 'Calendar', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('752feff5-2013-4db5-8293-8c4c21e13283', 'A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1', 2, 'Chat', 'Chat', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d67b4aec-55a8-4efb-a54c-416144366390', 'A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1', 3, 'Mail', 'Mail', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5831ec9c-b8e6-4b30-94cb-cd1bfaa5e811', 'A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1', 4, 'Space', 'Space', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A4D88CB3-A0EA-4326-8E04-760C4CAAA0E1';

/* SQL text to sync 4 entity field value row(s) for entity field ID 2B81FBAB-4A43-42A0-B9DE-4829E44566B7 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f058dd9b-e4d3-4969-8269-e0a0138ac8c4', '2B81FBAB-4A43-42A0-B9DE-4829E44566B7', 1, 'Google', 'Google', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('89edbb05-1dec-4027-a671-bab910be1fb9', '2B81FBAB-4A43-42A0-B9DE-4829E44566B7', 2, 'Microsoft 365', 'Microsoft 365', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ba3658eb-7c9a-4f9d-ae31-236853dd3c9b', '2B81FBAB-4A43-42A0-B9DE-4829E44566B7', 3, 'Slack', 'Slack', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0c395c63-61a1-4aa0-a7b1-7fb67023b1b2', '2B81FBAB-4A43-42A0-B9DE-4829E44566B7', 4, 'Zoom', 'Zoom', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 2B81FBAB-4A43-42A0-B9DE-4829E44566B7 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='2B81FBAB-4A43-42A0-B9DE-4829E44566B7';

/* SQL text to sync 7 entity field value row(s) for entity field ID 6A75CBA9-E795-4A69-8953-D933B6FF81D3 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('04e0befe-dee4-48dd-aa4e-4d7e15cf438d', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 1, 'Approval Request', 'Approval Request', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('591318d3-6c31-4516-8254-468b4c511a2a', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 2, 'Calendar Event', 'Calendar Event', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d7cf9df6-7dca-42ac-8c40-654fb47a684f', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 3, 'Chat Message', 'Chat Message', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8ca034c4-3ebf-43eb-9e65-9755775c2c71', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 4, 'Direct Message', 'Direct Message', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4c095c3d-48b4-405f-94ad-f010d5fc1728', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 5, 'Email', 'Email', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e3a3e895-bf83-4571-b2f2-7bb0825620e6', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 6, 'Mention', 'Mention', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('46bee913-17bd-43ae-8945-8b21f16c6bd9', '6A75CBA9-E795-4A69-8953-D933B6FF81D3', 7, 'Space Update', 'Space Update', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 6A75CBA9-E795-4A69-8953-D933B6FF81D3 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='6A75CBA9-E795-4A69-8953-D933B6FF81D3';

/* SQL text to sync 5 entity field value row(s) for entity field ID 0E09730A-2254-4418-97BC-C97D1CE36D02 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3d48cc5e-adf8-4b72-8790-2fb4512937ff', '0E09730A-2254-4418-97BC-C97D1CE36D02', 1, 'Dismissed', 'Dismissed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1c869d29-b4bd-47e2-bd01-3e4f7c8fc00a', '0E09730A-2254-4418-97BC-C97D1CE36D02', 2, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b0070ba5-1736-4814-a55a-3deaff467909', '0E09730A-2254-4418-97BC-C97D1CE36D02', 3, 'Reviewed', 'Reviewed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('64501992-480c-4040-abac-b2f6a1e5e40e', '0E09730A-2254-4418-97BC-C97D1CE36D02', 4, 'Skipped Cap', 'Skipped Cap', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cca8466d-21f9-4895-af9f-6dac94bf1cce', '0E09730A-2254-4418-97BC-C97D1CE36D02', 5, 'Surfaced', 'Surfaced', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 0E09730A-2254-4418-97BC-C97D1CE36D02 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='0E09730A-2254-4418-97BC-C97D1CE36D02';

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


/* Create Entity Relationship: MJ: Work Surface Types -> MJ: User Work Surface Preferences (One To Many via WorkSurfaceTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b337201a-8313-4a66-ae2c-8fbeb9491508' OR ([EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND [RelatedEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND [RelatedEntityJoinField] = 'WorkSurfaceTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b337201a-8313-4a66-ae2c-8fbeb9491508', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'WorkSurfaceTypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Work Surface Types -> MJ: Work Activities (One To Many via WorkSurfaceTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '785d0226-3949-4150-88d0-f25e35167b5e' OR ([EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND [RelatedEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND [RelatedEntityJoinField] = 'WorkSurfaceTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('785d0226-3949-4150-88d0-f25e35167b5e', 'D51BB773-621F-4C0B-A945-0B284F9D2055', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'WorkSurfaceTypeID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Work Activities (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2bdf9be4-d89f-45db-8e0b-c37ceb1b4eed' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2bdf9be4-d89f-45db-8e0b-c37ceb1b4eed', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'SourceEntityID', 'One To Many', 1, 1, 116, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: User Work Surface Preferences (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd210ccb6-377c-4266-9379-67b1dffd530f' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d210ccb6-377c-4266-9379-67b1dffd530f', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'UserID', 'One To Many', 1, 1, 163, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Work Activities (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8cd6cd0a-1bda-4db6-a100-3d03cf9aeeeb' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8cd6cd0a-1bda-4db6-a100-3d03cf9aeeeb', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'OwnerUserID', 'One To Many', 1, 1, 164, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Conversation Details -> MJ: Work Activities (One To Many via ConversationDetailID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8acab919-c31c-4942-876b-70f84f24fc74' OR ([EntityID] = '12248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND [RelatedEntityJoinField] = 'ConversationDetailID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8acab919-c31c-4942-876b-70f84f24fc74', '12248F34-2837-EF11-86D4-6045BDEE16E6', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'ConversationDetailID', 'One To Many', 1, 1, 13, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Communication Subscriptions -> MJ: User Work Surface Preferences (One To Many via SubscriptionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'fced1397-873f-4606-9db9-02cdcf355879' OR ([EntityID] = '4715579F-256B-4808-B008-86BD182C5C3A' AND [RelatedEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND [RelatedEntityJoinField] = 'SubscriptionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('fced1397-873f-4606-9db9-02cdcf355879', '4715579F-256B-4808-B008-86BD182C5C3A', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'SubscriptionID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: User Work Surface Preferences (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4281bdec-58c9-43d8-8ec1-72403212bedd' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4281bdec-58c9-43d8-8ec1-72403212bedd', 'B37E9516-3933-4B91-899B-9B192F025C71', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'UserConnectedAccountID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: Work Activities (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '112d8b74-561c-497b-acb4-d1ee2f752a53' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('112d8b74-561c-497b-acb4-d1ee2f752a53', 'B37E9516-3933-4B91-899B-9B192F025C71', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'UserConnectedAccountID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 985319FD-08A4-4FCD-840A-E26FFD28AD58 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='985319FD-08A4-4FCD-840A-E26FFD28AD58', @RelatedEntityNameFieldMap='User';

/* SQL text to update entity field related entity name field map for entity field ID F08FFF39-7950-42AE-A8A9-211882A8E4EC */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F08FFF39-7950-42AE-A8A9-211882A8E4EC', @RelatedEntityNameFieldMap='WorkSurfaceType';

/* Index for Foreign Keys for UserWorkSurfacePreference */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserID]);

-- Index for foreign key WorkSurfaceTypeID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WorkSurfaceTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([WorkSurfaceTypeID]);

-- Index for foreign key UserConnectedAccountID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserConnectedAccountID]);

-- Index for foreign key SubscriptionID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SubscriptionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([SubscriptionID]);

/* Base View SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: vwUserWorkSurfacePreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Work Surface Preferences
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserWorkSurfacePreference
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJWorkSurfaceType_WorkSurfaceTypeID.[Name] AS [WorkSurfaceType]
FROM
    [${flyway:defaultSchema}].[UserWorkSurfacePreference] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[WorkSurfaceType] AS MJWorkSurfaceType_WorkSurfaceTypeID
  ON
    [u].[WorkSurfaceTypeID] = MJWorkSurfaceType_WorkSurfaceTypeID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: Permissions for vwUserWorkSurfacePreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spCreateUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @WorkSurfaceTypeID uniqueidentifier,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @IsEnabled bit = NULL,
    @IncludeDirectMessages bit = NULL,
    @SelectedChannelsJSON_Clear bit = 0,
    @SelectedChannelsJSON nvarchar(MAX) = NULL,
    @ExclusionsJSON_Clear bit = 0,
    @ExclusionsJSON nvarchar(MAX) = NULL,
    @DailyCostCapUSD decimal(10, 4) = NULL,
    @DailySpendUSD decimal(10, 4) = NULL,
    @DailySpendDate_Clear bit = 0,
    @DailySpendDate date = NULL,
    @SyncCursor_Clear bit = 0,
    @SyncCursor nvarchar(1000) = NULL,
    @SubscriptionID_Clear bit = 0,
    @SubscriptionID uniqueidentifier = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserWorkSurfacePreference]
            (
                [ID],
                [UserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [IsEnabled],
                [IncludeDirectMessages],
                [SelectedChannelsJSON],
                [ExclusionsJSON],
                [DailyCostCapUSD],
                [DailySpendUSD],
                [DailySpendDate],
                [SyncCursor],
                [SubscriptionID],
                [LastSyncedAt],
                [LastError]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                ISNULL(@IsEnabled, 0),
                ISNULL(@IncludeDirectMessages, 0),
                CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, NULL) END,
                CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, NULL) END,
                ISNULL(@DailyCostCapUSD, 1.0000),
                ISNULL(@DailySpendUSD, 0.0000),
                CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, NULL) END,
                CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, NULL) END,
                CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserWorkSurfacePreference]
            (
                [UserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [IsEnabled],
                [IncludeDirectMessages],
                [SelectedChannelsJSON],
                [ExclusionsJSON],
                [DailyCostCapUSD],
                [DailySpendUSD],
                [DailySpendDate],
                [SyncCursor],
                [SubscriptionID],
                [LastSyncedAt],
                [LastError]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                ISNULL(@IsEnabled, 0),
                ISNULL(@IncludeDirectMessages, 0),
                CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, NULL) END,
                CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, NULL) END,
                ISNULL(@DailyCostCapUSD, 1.0000),
                ISNULL(@DailySpendUSD, 0.0000),
                CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, NULL) END,
                CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, NULL) END,
                CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Work Surface Preferences */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spUpdateUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @WorkSurfaceTypeID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @IsEnabled bit = NULL,
    @IncludeDirectMessages bit = NULL,
    @SelectedChannelsJSON_Clear bit = 0,
    @SelectedChannelsJSON nvarchar(MAX) = NULL,
    @ExclusionsJSON_Clear bit = 0,
    @ExclusionsJSON nvarchar(MAX) = NULL,
    @DailyCostCapUSD decimal(10, 4) = NULL,
    @DailySpendUSD decimal(10, 4) = NULL,
    @DailySpendDate_Clear bit = 0,
    @DailySpendDate date = NULL,
    @SyncCursor_Clear bit = 0,
    @SyncCursor nvarchar(1000) = NULL,
    @SubscriptionID_Clear bit = 0,
    @SubscriptionID uniqueidentifier = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserWorkSurfacePreference]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [WorkSurfaceTypeID] = ISNULL(@WorkSurfaceTypeID, [WorkSurfaceTypeID]),
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [IsEnabled] = ISNULL(@IsEnabled, [IsEnabled]),
        [IncludeDirectMessages] = ISNULL(@IncludeDirectMessages, [IncludeDirectMessages]),
        [SelectedChannelsJSON] = CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, [SelectedChannelsJSON]) END,
        [ExclusionsJSON] = CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, [ExclusionsJSON]) END,
        [DailyCostCapUSD] = ISNULL(@DailyCostCapUSD, [DailyCostCapUSD]),
        [DailySpendUSD] = ISNULL(@DailySpendUSD, [DailySpendUSD]),
        [DailySpendDate] = CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, [DailySpendDate]) END,
        [SyncCursor] = CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, [SyncCursor]) END,
        [SubscriptionID] = CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, [SubscriptionID]) END,
        [LastSyncedAt] = CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, [LastSyncedAt]) END,
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserWorkSurfacePreference table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserWorkSurfacePreference]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserWorkSurfacePreference];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserWorkSurfacePreference
ON [${flyway:defaultSchema}].[UserWorkSurfacePreference]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserWorkSurfacePreference]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserWorkSurfacePreference] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Work Surface Preferences */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spDeleteUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserWorkSurfacePreference]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Work Surface Preferences */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 67BB3894-4D04-4CA2-86AA-0A2A20BBA34D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='67BB3894-4D04-4CA2-86AA-0A2A20BBA34D', @RelatedEntityNameFieldMap='OwnerUser';

/* SQL text to update entity field related entity name field map for entity field ID 8DA1782F-3EE9-45FA-B218-03C76C9408B3 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='8DA1782F-3EE9-45FA-B218-03C76C9408B3', @RelatedEntityNameFieldMap='WorkSurfaceType';

/* SQL text to update entity field related entity name field map for entity field ID 605142C9-F995-419C-B235-E17980906F83 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='605142C9-F995-419C-B235-E17980906F83', @RelatedEntityNameFieldMap='SourceEntity';

/* SQL text to update entity field related entity name field map for entity field ID 7B15A6D5-A0F7-4CB4-BDF4-9FB79F63EBFD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='7B15A6D5-A0F7-4CB4-BDF4-9FB79F63EBFD', @RelatedEntityNameFieldMap='ConversationDetail';

/* Index for Foreign Keys for WorkActivity */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table WorkActivity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_WorkActivity_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_WorkActivity_OwnerUserID ON [${flyway:defaultSchema}].[WorkActivity] ([OwnerUserID]);

-- Index for foreign key WorkSurfaceTypeID in table WorkActivity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_WorkActivity_WorkSurfaceTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WorkSurfaceTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_WorkActivity_WorkSurfaceTypeID ON [${flyway:defaultSchema}].[WorkActivity] ([WorkSurfaceTypeID]);

-- Index for foreign key UserConnectedAccountID in table WorkActivity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_WorkActivity_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_WorkActivity_UserConnectedAccountID ON [${flyway:defaultSchema}].[WorkActivity] ([UserConnectedAccountID]);

-- Index for foreign key SourceEntityID in table WorkActivity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_WorkActivity_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_WorkActivity_SourceEntityID ON [${flyway:defaultSchema}].[WorkActivity] ([SourceEntityID]);

-- Index for foreign key ConversationDetailID in table WorkActivity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_WorkActivity_ConversationDetailID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[WorkActivity]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_WorkActivity_ConversationDetailID ON [${flyway:defaultSchema}].[WorkActivity] ([ConversationDetailID]);

/* Base View SQL for MJ: Work Activities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: vwWorkActivities
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Work Activities
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  WorkActivity
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwWorkActivities]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwWorkActivities];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwWorkActivities]
AS
SELECT
    w.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJWorkSurfaceType_WorkSurfaceTypeID.[Name] AS [WorkSurfaceType],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity],
    MJConversationDetail_ConversationDetailID.[ExternalID] AS [ConversationDetail]
FROM
    [${flyway:defaultSchema}].[WorkActivity] AS w
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [w].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[WorkSurfaceType] AS MJWorkSurfaceType_WorkSurfaceTypeID
  ON
    [w].[WorkSurfaceTypeID] = MJWorkSurfaceType_WorkSurfaceTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [w].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ConversationDetail] AS MJConversationDetail_ConversationDetailID
  ON
    [w].[ConversationDetailID] = MJConversationDetail_ConversationDetailID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Work Activities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: Permissions for vwWorkActivities
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Work Activities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: spCreateWorkActivity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR WorkActivity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateWorkActivity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateWorkActivity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateWorkActivity]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @WorkSurfaceTypeID uniqueidentifier,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @ActivityKind nvarchar(30),
    @ExternalItemKey nvarchar(500),
    @ExternalThreadKey_Clear bit = 0,
    @ExternalThreadKey nvarchar(500) = NULL,
    @ChannelOrFolderKey_Clear bit = 0,
    @ChannelOrFolderKey nvarchar(255) = NULL,
    @SubjectOrTitle_Clear bit = 0,
    @SubjectOrTitle nvarchar(500) = NULL,
    @Summary_Clear bit = 0,
    @Summary nvarchar(2000) = NULL,
    @ParticipantsJSON_Clear bit = 0,
    @ParticipantsJSON nvarchar(MAX) = NULL,
    @OccurredAt datetimeoffset,
    @DeepLinkURL_Clear bit = 0,
    @DeepLinkURL nvarchar(1000) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(255) = NULL,
    @SensitivityLabel_Clear bit = 0,
    @SensitivityLabel nvarchar(100) = NULL,
    @IsObservedContent bit = NULL,
    @AttentionStatus nvarchar(30) = NULL,
    @SurfacedAt_Clear bit = 0,
    @SurfacedAt datetimeoffset = NULL,
    @ConversationDetailID_Clear bit = 0,
    @ConversationDetailID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[WorkActivity]
            (
                [ID],
                [OwnerUserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [ActivityKind],
                [ExternalItemKey],
                [ExternalThreadKey],
                [ChannelOrFolderKey],
                [SubjectOrTitle],
                [Summary],
                [ParticipantsJSON],
                [OccurredAt],
                [DeepLinkURL],
                [SourceEntityID],
                [SourceRecordID],
                [SensitivityLabel],
                [IsObservedContent],
                [AttentionStatus],
                [SurfacedAt],
                [ConversationDetailID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                @ActivityKind,
                @ExternalItemKey,
                CASE WHEN @ExternalThreadKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalThreadKey, NULL) END,
                CASE WHEN @ChannelOrFolderKey_Clear = 1 THEN NULL ELSE ISNULL(@ChannelOrFolderKey, NULL) END,
                CASE WHEN @SubjectOrTitle_Clear = 1 THEN NULL ELSE ISNULL(@SubjectOrTitle, NULL) END,
                CASE WHEN @Summary_Clear = 1 THEN NULL ELSE ISNULL(@Summary, NULL) END,
                CASE WHEN @ParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ParticipantsJSON, NULL) END,
                @OccurredAt,
                CASE WHEN @DeepLinkURL_Clear = 1 THEN NULL ELSE ISNULL(@DeepLinkURL, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END,
                CASE WHEN @SensitivityLabel_Clear = 1 THEN NULL ELSE ISNULL(@SensitivityLabel, NULL) END,
                ISNULL(@IsObservedContent, 1),
                ISNULL(@AttentionStatus, 'Pending'),
                CASE WHEN @SurfacedAt_Clear = 1 THEN NULL ELSE ISNULL(@SurfacedAt, NULL) END,
                CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[WorkActivity]
            (
                [OwnerUserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [ActivityKind],
                [ExternalItemKey],
                [ExternalThreadKey],
                [ChannelOrFolderKey],
                [SubjectOrTitle],
                [Summary],
                [ParticipantsJSON],
                [OccurredAt],
                [DeepLinkURL],
                [SourceEntityID],
                [SourceRecordID],
                [SensitivityLabel],
                [IsObservedContent],
                [AttentionStatus],
                [SurfacedAt],
                [ConversationDetailID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                @ActivityKind,
                @ExternalItemKey,
                CASE WHEN @ExternalThreadKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalThreadKey, NULL) END,
                CASE WHEN @ChannelOrFolderKey_Clear = 1 THEN NULL ELSE ISNULL(@ChannelOrFolderKey, NULL) END,
                CASE WHEN @SubjectOrTitle_Clear = 1 THEN NULL ELSE ISNULL(@SubjectOrTitle, NULL) END,
                CASE WHEN @Summary_Clear = 1 THEN NULL ELSE ISNULL(@Summary, NULL) END,
                CASE WHEN @ParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ParticipantsJSON, NULL) END,
                @OccurredAt,
                CASE WHEN @DeepLinkURL_Clear = 1 THEN NULL ELSE ISNULL(@DeepLinkURL, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END,
                CASE WHEN @SensitivityLabel_Clear = 1 THEN NULL ELSE ISNULL(@SensitivityLabel, NULL) END,
                ISNULL(@IsObservedContent, 1),
                ISNULL(@AttentionStatus, 'Pending'),
                CASE WHEN @SurfacedAt_Clear = 1 THEN NULL ELSE ISNULL(@SurfacedAt, NULL) END,
                CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwWorkActivities] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Work Activities */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Work Activities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: spUpdateWorkActivity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR WorkActivity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateWorkActivity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateWorkActivity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateWorkActivity]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @WorkSurfaceTypeID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @ActivityKind nvarchar(30) = NULL,
    @ExternalItemKey nvarchar(500) = NULL,
    @ExternalThreadKey_Clear bit = 0,
    @ExternalThreadKey nvarchar(500) = NULL,
    @ChannelOrFolderKey_Clear bit = 0,
    @ChannelOrFolderKey nvarchar(255) = NULL,
    @SubjectOrTitle_Clear bit = 0,
    @SubjectOrTitle nvarchar(500) = NULL,
    @Summary_Clear bit = 0,
    @Summary nvarchar(2000) = NULL,
    @ParticipantsJSON_Clear bit = 0,
    @ParticipantsJSON nvarchar(MAX) = NULL,
    @OccurredAt datetimeoffset = NULL,
    @DeepLinkURL_Clear bit = 0,
    @DeepLinkURL nvarchar(1000) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(255) = NULL,
    @SensitivityLabel_Clear bit = 0,
    @SensitivityLabel nvarchar(100) = NULL,
    @IsObservedContent bit = NULL,
    @AttentionStatus nvarchar(30) = NULL,
    @SurfacedAt_Clear bit = 0,
    @SurfacedAt datetimeoffset = NULL,
    @ConversationDetailID_Clear bit = 0,
    @ConversationDetailID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[WorkActivity]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [WorkSurfaceTypeID] = ISNULL(@WorkSurfaceTypeID, [WorkSurfaceTypeID]),
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [ActivityKind] = ISNULL(@ActivityKind, [ActivityKind]),
        [ExternalItemKey] = ISNULL(@ExternalItemKey, [ExternalItemKey]),
        [ExternalThreadKey] = CASE WHEN @ExternalThreadKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalThreadKey, [ExternalThreadKey]) END,
        [ChannelOrFolderKey] = CASE WHEN @ChannelOrFolderKey_Clear = 1 THEN NULL ELSE ISNULL(@ChannelOrFolderKey, [ChannelOrFolderKey]) END,
        [SubjectOrTitle] = CASE WHEN @SubjectOrTitle_Clear = 1 THEN NULL ELSE ISNULL(@SubjectOrTitle, [SubjectOrTitle]) END,
        [Summary] = CASE WHEN @Summary_Clear = 1 THEN NULL ELSE ISNULL(@Summary, [Summary]) END,
        [ParticipantsJSON] = CASE WHEN @ParticipantsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ParticipantsJSON, [ParticipantsJSON]) END,
        [OccurredAt] = ISNULL(@OccurredAt, [OccurredAt]),
        [DeepLinkURL] = CASE WHEN @DeepLinkURL_Clear = 1 THEN NULL ELSE ISNULL(@DeepLinkURL, [DeepLinkURL]) END,
        [SourceEntityID] = CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, [SourceEntityID]) END,
        [SourceRecordID] = CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, [SourceRecordID]) END,
        [SensitivityLabel] = CASE WHEN @SensitivityLabel_Clear = 1 THEN NULL ELSE ISNULL(@SensitivityLabel, [SensitivityLabel]) END,
        [IsObservedContent] = ISNULL(@IsObservedContent, [IsObservedContent]),
        [AttentionStatus] = ISNULL(@AttentionStatus, [AttentionStatus]),
        [SurfacedAt] = CASE WHEN @SurfacedAt_Clear = 1 THEN NULL ELSE ISNULL(@SurfacedAt, [SurfacedAt]) END,
        [ConversationDetailID] = CASE WHEN @ConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationDetailID, [ConversationDetailID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwWorkActivities] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwWorkActivities]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the WorkActivity table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateWorkActivity]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateWorkActivity];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateWorkActivity
ON [${flyway:defaultSchema}].[WorkActivity]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[WorkActivity]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[WorkActivity] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Work Activities */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Work Activities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Activities
-- Item: spDeleteWorkActivity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR WorkActivity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteWorkActivity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteWorkActivity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteWorkActivity]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[WorkActivity]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Work Activities */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for WorkSurfaceType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* Base View SQL for MJ: Work Surface Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: vwWorkSurfaceTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Work Surface Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  WorkSurfaceType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwWorkSurfaceTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwWorkSurfaceTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwWorkSurfaceTypes]
AS
SELECT
    w.*
FROM
    [${flyway:defaultSchema}].[WorkSurfaceType] AS w
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkSurfaceTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Work Surface Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: Permissions for vwWorkSurfaceTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkSurfaceTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Work Surface Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: spCreateWorkSurfaceType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR WorkSurfaceType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateWorkSurfaceType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateWorkSurfaceType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateWorkSurfaceType]
    @ID uniqueidentifier = NULL,
    @Code nvarchar(50),
    @Name nvarchar(100),
    @Category nvarchar(30),
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @DriverClass nvarchar(255),
    @SupportsChannelSelection bit = NULL,
    @SupportsDirectMessages bit = NULL,
    @SupportsPushNotifications bit = NULL,
    @IsEnabledForOrg bit = NULL,
    @DefaultDailyCostCapUSD decimal(10, 4) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[WorkSurfaceType]
            (
                [ID],
                [Code],
                [Name],
                [Category],
                [ConnectedAccountProvider],
                [DriverClass],
                [SupportsChannelSelection],
                [SupportsDirectMessages],
                [SupportsPushNotifications],
                [IsEnabledForOrg],
                [DefaultDailyCostCapUSD],
                [IconClass],
                [Description],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Code,
                @Name,
                @Category,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                @DriverClass,
                ISNULL(@SupportsChannelSelection, 0),
                ISNULL(@SupportsDirectMessages, 0),
                ISNULL(@SupportsPushNotifications, 0),
                ISNULL(@IsEnabledForOrg, 0),
                ISNULL(@DefaultDailyCostCapUSD, 1.0000),
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[WorkSurfaceType]
            (
                [Code],
                [Name],
                [Category],
                [ConnectedAccountProvider],
                [DriverClass],
                [SupportsChannelSelection],
                [SupportsDirectMessages],
                [SupportsPushNotifications],
                [IsEnabledForOrg],
                [DefaultDailyCostCapUSD],
                [IconClass],
                [Description],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Code,
                @Name,
                @Category,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                @DriverClass,
                ISNULL(@SupportsChannelSelection, 0),
                ISNULL(@SupportsDirectMessages, 0),
                ISNULL(@SupportsPushNotifications, 0),
                ISNULL(@IsEnabledForOrg, 0),
                ISNULL(@DefaultDailyCostCapUSD, 1.0000),
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwWorkSurfaceTypes] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkSurfaceType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Work Surface Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkSurfaceType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Work Surface Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: spUpdateWorkSurfaceType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR WorkSurfaceType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateWorkSurfaceType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateWorkSurfaceType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateWorkSurfaceType]
    @ID uniqueidentifier,
    @Code nvarchar(50) = NULL,
    @Name nvarchar(100) = NULL,
    @Category nvarchar(30) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @DriverClass nvarchar(255) = NULL,
    @SupportsChannelSelection bit = NULL,
    @SupportsDirectMessages bit = NULL,
    @SupportsPushNotifications bit = NULL,
    @IsEnabledForOrg bit = NULL,
    @DefaultDailyCostCapUSD decimal(10, 4) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[WorkSurfaceType]
    SET
        [Code] = ISNULL(@Code, [Code]),
        [Name] = ISNULL(@Name, [Name]),
        [Category] = ISNULL(@Category, [Category]),
        [ConnectedAccountProvider] = CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, [ConnectedAccountProvider]) END,
        [DriverClass] = ISNULL(@DriverClass, [DriverClass]),
        [SupportsChannelSelection] = ISNULL(@SupportsChannelSelection, [SupportsChannelSelection]),
        [SupportsDirectMessages] = ISNULL(@SupportsDirectMessages, [SupportsDirectMessages]),
        [SupportsPushNotifications] = ISNULL(@SupportsPushNotifications, [SupportsPushNotifications]),
        [IsEnabledForOrg] = ISNULL(@IsEnabledForOrg, [IsEnabledForOrg]),
        [DefaultDailyCostCapUSD] = ISNULL(@DefaultDailyCostCapUSD, [DefaultDailyCostCapUSD]),
        [IconClass] = CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, [IconClass]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwWorkSurfaceTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwWorkSurfaceTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkSurfaceType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the WorkSurfaceType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateWorkSurfaceType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateWorkSurfaceType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateWorkSurfaceType
ON [${flyway:defaultSchema}].[WorkSurfaceType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[WorkSurfaceType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[WorkSurfaceType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Work Surface Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkSurfaceType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Work Surface Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Work Surface Types
-- Item: spDeleteWorkSurfaceType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR WorkSurfaceType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteWorkSurfaceType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteWorkSurfaceType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteWorkSurfaceType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[WorkSurfaceType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkSurfaceType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Work Surface Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkSurfaceType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Conversation Details */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversation Details
-- Item: spDeleteConversationDetail
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ConversationDetail
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteConversationDetail]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteConversationDetail];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteConversationDetail]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentContextItem using cursor to call spUpdateAIAgentContextItem
    DECLARE @MJAIAgentContextItems_ConversationDetailIDID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_AgentRunID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_AgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_EventType nvarchar(20)
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ItemType nvarchar(30)
    DECLARE @MJAIAgentContextItems_ConversationDetailID_AgentNoteID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_AgentExampleID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_SkillID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_GraphConceptID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ScopedPromptPartID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ItemEntityID uniqueidentifier
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ItemRecordID nvarchar(450)
    DECLARE @MJAIAgentContextItems_ConversationDetailID_ShortID nvarchar(10)
    DECLARE @MJAIAgentContextItems_ConversationDetailID_Rank int
    DECLARE @MJAIAgentContextItems_ConversationDetailID_Similarity decimal(5, 4)
    DECLARE @MJAIAgentContextItems_ConversationDetailID_Details nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [AgentRunID], [AgentRunStepID], [AgentSessionID], [ConversationDetailID], [EventType], [ItemType], [AgentNoteID], [AgentExampleID], [SkillID], [GraphConceptID], [ScopedPromptPartID], [ItemEntityID], [ItemRecordID], [ShortID], [Rank], [Similarity], [Details]
        FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [ConversationDetailID] = @ID

    OPEN cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor INTO @MJAIAgentContextItems_ConversationDetailIDID, @MJAIAgentContextItems_ConversationDetailID_AgentRunID, @MJAIAgentContextItems_ConversationDetailID_AgentRunStepID, @MJAIAgentContextItems_ConversationDetailID_AgentSessionID, @MJAIAgentContextItems_ConversationDetailID_ConversationDetailID, @MJAIAgentContextItems_ConversationDetailID_EventType, @MJAIAgentContextItems_ConversationDetailID_ItemType, @MJAIAgentContextItems_ConversationDetailID_AgentNoteID, @MJAIAgentContextItems_ConversationDetailID_AgentExampleID, @MJAIAgentContextItems_ConversationDetailID_SkillID, @MJAIAgentContextItems_ConversationDetailID_GraphConceptID, @MJAIAgentContextItems_ConversationDetailID_ScopedPromptPartID, @MJAIAgentContextItems_ConversationDetailID_ItemEntityID, @MJAIAgentContextItems_ConversationDetailID_ItemRecordID, @MJAIAgentContextItems_ConversationDetailID_ShortID, @MJAIAgentContextItems_ConversationDetailID_Rank, @MJAIAgentContextItems_ConversationDetailID_Similarity, @MJAIAgentContextItems_ConversationDetailID_Details

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentContextItems_ConversationDetailID_ConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentContextItem] @ID = @MJAIAgentContextItems_ConversationDetailIDID, @AgentRunID = @MJAIAgentContextItems_ConversationDetailID_AgentRunID, @AgentRunStepID = @MJAIAgentContextItems_ConversationDetailID_AgentRunStepID, @AgentSessionID = @MJAIAgentContextItems_ConversationDetailID_AgentSessionID, @ConversationDetailID_Clear = 1, @ConversationDetailID = @MJAIAgentContextItems_ConversationDetailID_ConversationDetailID, @EventType = @MJAIAgentContextItems_ConversationDetailID_EventType, @ItemType = @MJAIAgentContextItems_ConversationDetailID_ItemType, @AgentNoteID = @MJAIAgentContextItems_ConversationDetailID_AgentNoteID, @AgentExampleID = @MJAIAgentContextItems_ConversationDetailID_AgentExampleID, @SkillID = @MJAIAgentContextItems_ConversationDetailID_SkillID, @GraphConceptID = @MJAIAgentContextItems_ConversationDetailID_GraphConceptID, @ScopedPromptPartID = @MJAIAgentContextItems_ConversationDetailID_ScopedPromptPartID, @ItemEntityID = @MJAIAgentContextItems_ConversationDetailID_ItemEntityID, @ItemRecordID = @MJAIAgentContextItems_ConversationDetailID_ItemRecordID, @ShortID = @MJAIAgentContextItems_ConversationDetailID_ShortID, @Rank = @MJAIAgentContextItems_ConversationDetailID_Rank, @Similarity = @MJAIAgentContextItems_ConversationDetailID_Similarity, @Details = @MJAIAgentContextItems_ConversationDetailID_Details

        FETCH NEXT FROM cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor INTO @MJAIAgentContextItems_ConversationDetailIDID, @MJAIAgentContextItems_ConversationDetailID_AgentRunID, @MJAIAgentContextItems_ConversationDetailID_AgentRunStepID, @MJAIAgentContextItems_ConversationDetailID_AgentSessionID, @MJAIAgentContextItems_ConversationDetailID_ConversationDetailID, @MJAIAgentContextItems_ConversationDetailID_EventType, @MJAIAgentContextItems_ConversationDetailID_ItemType, @MJAIAgentContextItems_ConversationDetailID_AgentNoteID, @MJAIAgentContextItems_ConversationDetailID_AgentExampleID, @MJAIAgentContextItems_ConversationDetailID_SkillID, @MJAIAgentContextItems_ConversationDetailID_GraphConceptID, @MJAIAgentContextItems_ConversationDetailID_ScopedPromptPartID, @MJAIAgentContextItems_ConversationDetailID_ItemEntityID, @MJAIAgentContextItems_ConversationDetailID_ItemRecordID, @MJAIAgentContextItems_ConversationDetailID_ShortID, @MJAIAgentContextItems_ConversationDetailID_Rank, @MJAIAgentContextItems_ConversationDetailID_Similarity, @MJAIAgentContextItems_ConversationDetailID_Details
    END

    CLOSE cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor
    DEALLOCATE cascade_update_MJAIAgentContextItems_ConversationDetailID_cursor
    
    -- Cascade update on AIAgentExample using cursor to call spUpdateAIAgentExample
    DECLARE @MJAIAgentExamples_SourceConversationDetailIDID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_AgentID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_UserID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_Type nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_ExampleInput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_ExampleOutput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_IsAutoGenerated bit
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_SuccessScore decimal(5, 2)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_Status nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_AccessCount int
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [UserID], [CompanyID], [Type], [ExampleInput], [ExampleOutput], [IsAutoGenerated], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [SuccessScore], [Comments], [Status], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [EmbeddingVectorBinary]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [SourceConversationDetailID] = @ID

    OPEN cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor INTO @MJAIAgentExamples_SourceConversationDetailIDID, @MJAIAgentExamples_SourceConversationDetailID_AgentID, @MJAIAgentExamples_SourceConversationDetailID_UserID, @MJAIAgentExamples_SourceConversationDetailID_CompanyID, @MJAIAgentExamples_SourceConversationDetailID_Type, @MJAIAgentExamples_SourceConversationDetailID_ExampleInput, @MJAIAgentExamples_SourceConversationDetailID_ExampleOutput, @MJAIAgentExamples_SourceConversationDetailID_IsAutoGenerated, @MJAIAgentExamples_SourceConversationDetailID_SourceConversationID, @MJAIAgentExamples_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentExamples_SourceConversationDetailID_SourceAIAgentRunID, @MJAIAgentExamples_SourceConversationDetailID_SuccessScore, @MJAIAgentExamples_SourceConversationDetailID_Comments, @MJAIAgentExamples_SourceConversationDetailID_Status, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVector, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingModelID, @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceConversationDetailID_SecondaryScopes, @MJAIAgentExamples_SourceConversationDetailID_LastAccessedAt, @MJAIAgentExamples_SourceConversationDetailID_AccessCount, @MJAIAgentExamples_SourceConversationDetailID_ExpiresAt, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVectorBinary

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentExamples_SourceConversationDetailID_SourceConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentExample] @ID = @MJAIAgentExamples_SourceConversationDetailIDID, @AgentID = @MJAIAgentExamples_SourceConversationDetailID_AgentID, @UserID = @MJAIAgentExamples_SourceConversationDetailID_UserID, @CompanyID = @MJAIAgentExamples_SourceConversationDetailID_CompanyID, @Type = @MJAIAgentExamples_SourceConversationDetailID_Type, @ExampleInput = @MJAIAgentExamples_SourceConversationDetailID_ExampleInput, @ExampleOutput = @MJAIAgentExamples_SourceConversationDetailID_ExampleOutput, @IsAutoGenerated = @MJAIAgentExamples_SourceConversationDetailID_IsAutoGenerated, @SourceConversationID = @MJAIAgentExamples_SourceConversationDetailID_SourceConversationID, @SourceConversationDetailID_Clear = 1, @SourceConversationDetailID = @MJAIAgentExamples_SourceConversationDetailID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentExamples_SourceConversationDetailID_SourceAIAgentRunID, @SuccessScore = @MJAIAgentExamples_SourceConversationDetailID_SuccessScore, @Comments = @MJAIAgentExamples_SourceConversationDetailID_Comments, @Status = @MJAIAgentExamples_SourceConversationDetailID_Status, @EmbeddingVector = @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentExamples_SourceConversationDetailID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentExamples_SourceConversationDetailID_SecondaryScopes, @LastAccessedAt = @MJAIAgentExamples_SourceConversationDetailID_LastAccessedAt, @AccessCount = @MJAIAgentExamples_SourceConversationDetailID_AccessCount, @ExpiresAt = @MJAIAgentExamples_SourceConversationDetailID_ExpiresAt, @EmbeddingVectorBinary = @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVectorBinary

        FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor INTO @MJAIAgentExamples_SourceConversationDetailIDID, @MJAIAgentExamples_SourceConversationDetailID_AgentID, @MJAIAgentExamples_SourceConversationDetailID_UserID, @MJAIAgentExamples_SourceConversationDetailID_CompanyID, @MJAIAgentExamples_SourceConversationDetailID_Type, @MJAIAgentExamples_SourceConversationDetailID_ExampleInput, @MJAIAgentExamples_SourceConversationDetailID_ExampleOutput, @MJAIAgentExamples_SourceConversationDetailID_IsAutoGenerated, @MJAIAgentExamples_SourceConversationDetailID_SourceConversationID, @MJAIAgentExamples_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentExamples_SourceConversationDetailID_SourceAIAgentRunID, @MJAIAgentExamples_SourceConversationDetailID_SuccessScore, @MJAIAgentExamples_SourceConversationDetailID_Comments, @MJAIAgentExamples_SourceConversationDetailID_Status, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVector, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingModelID, @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceConversationDetailID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceConversationDetailID_SecondaryScopes, @MJAIAgentExamples_SourceConversationDetailID_LastAccessedAt, @MJAIAgentExamples_SourceConversationDetailID_AccessCount, @MJAIAgentExamples_SourceConversationDetailID_ExpiresAt, @MJAIAgentExamples_SourceConversationDetailID_EmbeddingVectorBinary
    END

    CLOSE cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor
    DEALLOCATE cascade_update_MJAIAgentExamples_SourceConversationDetailID_cursor
    
    -- Cascade update on AIAgentLearningCycleProposalSource using cursor to call spUpdateAIAgentLearningCycleProposalSource
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_ProposalID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_Role nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_TrustTierAtSnapshot nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceNoteID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceAgentRunID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphConceptID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphEdgeID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [ProposalID], [Role], [TrustTierAtSnapshot], [SourceNoteID], [SourceAgentRunID], [SourceConversationDetailID], [SourceGraphConceptID], [SourceGraphEdgeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceConversationDetailID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceConversationDetailIDID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_Role, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycleProposalSource] @ID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailIDID, @ProposalID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_ProposalID, @Role = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_Role, @TrustTierAtSnapshot = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_TrustTierAtSnapshot, @SourceNoteID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceNoteID, @SourceAgentRunID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceAgentRunID, @SourceConversationDetailID_Clear = 1, @SourceConversationDetailID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceConversationDetailID, @SourceGraphConceptID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphConceptID, @SourceGraphEdgeID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphEdgeID, @SourceEntityID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceEntityID, @SourceRecordID = @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceConversationDetailIDID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_Role, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_SourceRecordID
    END

    CLOSE cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycleProposalSources_SourceConversationDetailID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_SourceConversationDetailIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_AccessCount int
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_IsCanonical bit
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationDetailID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [SourceConversationDetailID] = @ID

    OPEN cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor INTO @MJAIAgentNotes_SourceConversationDetailIDID, @MJAIAgentNotes_SourceConversationDetailID_AgentID, @MJAIAgentNotes_SourceConversationDetailID_AgentNoteTypeID, @MJAIAgentNotes_SourceConversationDetailID_Note, @MJAIAgentNotes_SourceConversationDetailID_UserID, @MJAIAgentNotes_SourceConversationDetailID_Type, @MJAIAgentNotes_SourceConversationDetailID_IsAutoGenerated, @MJAIAgentNotes_SourceConversationDetailID_Comments, @MJAIAgentNotes_SourceConversationDetailID_Status, @MJAIAgentNotes_SourceConversationDetailID_SourceConversationID, @MJAIAgentNotes_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentNotes_SourceConversationDetailID_SourceAIAgentRunID, @MJAIAgentNotes_SourceConversationDetailID_CompanyID, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVector, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingModelID, @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceConversationDetailID_SecondaryScopes, @MJAIAgentNotes_SourceConversationDetailID_LastAccessedAt, @MJAIAgentNotes_SourceConversationDetailID_AccessCount, @MJAIAgentNotes_SourceConversationDetailID_ExpiresAt, @MJAIAgentNotes_SourceConversationDetailID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceConversationDetailID_ConsolidationCount, @MJAIAgentNotes_SourceConversationDetailID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceConversationDetailID_ProtectionTier, @MJAIAgentNotes_SourceConversationDetailID_ImportanceScore, @MJAIAgentNotes_SourceConversationDetailID_AuthorType, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceConversationDetailID_IsCanonical, @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedByUserID, @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedAt, @MJAIAgentNotes_SourceConversationDetailID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_SourceConversationDetailID_SourceConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_SourceConversationDetailIDID, @AgentID = @MJAIAgentNotes_SourceConversationDetailID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_SourceConversationDetailID_AgentNoteTypeID, @Note = @MJAIAgentNotes_SourceConversationDetailID_Note, @UserID = @MJAIAgentNotes_SourceConversationDetailID_UserID, @Type = @MJAIAgentNotes_SourceConversationDetailID_Type, @IsAutoGenerated = @MJAIAgentNotes_SourceConversationDetailID_IsAutoGenerated, @Comments = @MJAIAgentNotes_SourceConversationDetailID_Comments, @Status = @MJAIAgentNotes_SourceConversationDetailID_Status, @SourceConversationID = @MJAIAgentNotes_SourceConversationDetailID_SourceConversationID, @SourceConversationDetailID_Clear = 1, @SourceConversationDetailID = @MJAIAgentNotes_SourceConversationDetailID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentNotes_SourceConversationDetailID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_SourceConversationDetailID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_SourceConversationDetailID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_SourceConversationDetailID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_SourceConversationDetailID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_SourceConversationDetailID_AccessCount, @ExpiresAt = @MJAIAgentNotes_SourceConversationDetailID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_SourceConversationDetailID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_SourceConversationDetailID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_SourceConversationDetailID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_SourceConversationDetailID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_SourceConversationDetailID_ImportanceScore, @AuthorType = @MJAIAgentNotes_SourceConversationDetailID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_SourceConversationDetailID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_SourceConversationDetailID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor INTO @MJAIAgentNotes_SourceConversationDetailIDID, @MJAIAgentNotes_SourceConversationDetailID_AgentID, @MJAIAgentNotes_SourceConversationDetailID_AgentNoteTypeID, @MJAIAgentNotes_SourceConversationDetailID_Note, @MJAIAgentNotes_SourceConversationDetailID_UserID, @MJAIAgentNotes_SourceConversationDetailID_Type, @MJAIAgentNotes_SourceConversationDetailID_IsAutoGenerated, @MJAIAgentNotes_SourceConversationDetailID_Comments, @MJAIAgentNotes_SourceConversationDetailID_Status, @MJAIAgentNotes_SourceConversationDetailID_SourceConversationID, @MJAIAgentNotes_SourceConversationDetailID_SourceConversationDetailID, @MJAIAgentNotes_SourceConversationDetailID_SourceAIAgentRunID, @MJAIAgentNotes_SourceConversationDetailID_CompanyID, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVector, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingModelID, @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceConversationDetailID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceConversationDetailID_SecondaryScopes, @MJAIAgentNotes_SourceConversationDetailID_LastAccessedAt, @MJAIAgentNotes_SourceConversationDetailID_AccessCount, @MJAIAgentNotes_SourceConversationDetailID_ExpiresAt, @MJAIAgentNotes_SourceConversationDetailID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceConversationDetailID_ConsolidationCount, @MJAIAgentNotes_SourceConversationDetailID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceConversationDetailID_ProtectionTier, @MJAIAgentNotes_SourceConversationDetailID_ImportanceScore, @MJAIAgentNotes_SourceConversationDetailID_AuthorType, @MJAIAgentNotes_SourceConversationDetailID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceConversationDetailID_IsCanonical, @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedByUserID, @MJAIAgentNotes_SourceConversationDetailID_CanonApprovedAt, @MJAIAgentNotes_SourceConversationDetailID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_SourceConversationDetailID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_ConversationDetailIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_ConversationDetailID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationDetailID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationDetailID_Success bit
    DECLARE @MJAIAgentRuns_ConversationDetailID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConversationDetailID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_ConversationDetailID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_ConversationDetailID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_ConversationDetailID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_ConversationDetailID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_Verbose bit
    DECLARE @MJAIAgentRuns_ConversationDetailID_EffortLevel int
    DECLARE @MJAIAgentRuns_ConversationDetailID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_ConversationDetailID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_ConversationDetailID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationDetailID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_ConversationDetailID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationDetailID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationDetailID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationDetailID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationDetailID_PlanMode bit
    DECLARE @MJAIAgentRuns_ConversationDetailID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_ConversationDetailID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_ConversationDetailID_BoundActionParams nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentRuns_ConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ConversationDetailID] = @ID

    OPEN cascade_update_MJAIAgentRuns_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConversationDetailID_cursor INTO @MJAIAgentRuns_ConversationDetailIDID, @MJAIAgentRuns_ConversationDetailID_AgentID, @MJAIAgentRuns_ConversationDetailID_ParentRunID, @MJAIAgentRuns_ConversationDetailID_Status, @MJAIAgentRuns_ConversationDetailID_StartedAt, @MJAIAgentRuns_ConversationDetailID_CompletedAt, @MJAIAgentRuns_ConversationDetailID_Success, @MJAIAgentRuns_ConversationDetailID_ErrorMessage, @MJAIAgentRuns_ConversationDetailID_ConversationID, @MJAIAgentRuns_ConversationDetailID_UserID, @MJAIAgentRuns_ConversationDetailID_Result, @MJAIAgentRuns_ConversationDetailID_AgentState, @MJAIAgentRuns_ConversationDetailID_TotalTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCost, @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalCostRollup, @MJAIAgentRuns_ConversationDetailID_ConversationDetailID, @MJAIAgentRuns_ConversationDetailID_ConversationDetailSequence, @MJAIAgentRuns_ConversationDetailID_CancellationReason, @MJAIAgentRuns_ConversationDetailID_FinalStep, @MJAIAgentRuns_ConversationDetailID_FinalPayload, @MJAIAgentRuns_ConversationDetailID_Message, @MJAIAgentRuns_ConversationDetailID_LastRunID, @MJAIAgentRuns_ConversationDetailID_StartingPayload, @MJAIAgentRuns_ConversationDetailID_TotalPromptIterations, @MJAIAgentRuns_ConversationDetailID_ConfigurationID, @MJAIAgentRuns_ConversationDetailID_OverrideModelID, @MJAIAgentRuns_ConversationDetailID_OverrideVendorID, @MJAIAgentRuns_ConversationDetailID_Data, @MJAIAgentRuns_ConversationDetailID_Verbose, @MJAIAgentRuns_ConversationDetailID_EffortLevel, @MJAIAgentRuns_ConversationDetailID_RunName, @MJAIAgentRuns_ConversationDetailID_Comments, @MJAIAgentRuns_ConversationDetailID_ScheduledJobRunID, @MJAIAgentRuns_ConversationDetailID_TestRunID, @MJAIAgentRuns_ConversationDetailID_PrimaryScopeEntityID, @MJAIAgentRuns_ConversationDetailID_PrimaryScopeRecordID, @MJAIAgentRuns_ConversationDetailID_SecondaryScopes, @MJAIAgentRuns_ConversationDetailID_ExternalReferenceID, @MJAIAgentRuns_ConversationDetailID_CompanyID, @MJAIAgentRuns_ConversationDetailID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConversationDetailID_LastHeartbeatAt, @MJAIAgentRuns_ConversationDetailID_AgentSessionID, @MJAIAgentRuns_ConversationDetailID_PlanMode, @MJAIAgentRuns_ConversationDetailID_ExternalSessionID, @MJAIAgentRuns_ConversationDetailID_ContinuationDepth, @MJAIAgentRuns_ConversationDetailID_BoundActionParams

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_ConversationDetailID_ConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_ConversationDetailIDID, @AgentID = @MJAIAgentRuns_ConversationDetailID_AgentID, @ParentRunID = @MJAIAgentRuns_ConversationDetailID_ParentRunID, @Status = @MJAIAgentRuns_ConversationDetailID_Status, @StartedAt = @MJAIAgentRuns_ConversationDetailID_StartedAt, @CompletedAt = @MJAIAgentRuns_ConversationDetailID_CompletedAt, @Success = @MJAIAgentRuns_ConversationDetailID_Success, @ErrorMessage = @MJAIAgentRuns_ConversationDetailID_ErrorMessage, @ConversationID = @MJAIAgentRuns_ConversationDetailID_ConversationID, @UserID = @MJAIAgentRuns_ConversationDetailID_UserID, @Result = @MJAIAgentRuns_ConversationDetailID_Result, @AgentState = @MJAIAgentRuns_ConversationDetailID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_ConversationDetailID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_ConversationDetailID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_ConversationDetailID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_ConversationDetailID_TotalCostRollup, @ConversationDetailID_Clear = 1, @ConversationDetailID = @MJAIAgentRuns_ConversationDetailID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_ConversationDetailID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_ConversationDetailID_CancellationReason, @FinalStep = @MJAIAgentRuns_ConversationDetailID_FinalStep, @FinalPayload = @MJAIAgentRuns_ConversationDetailID_FinalPayload, @Message = @MJAIAgentRuns_ConversationDetailID_Message, @LastRunID = @MJAIAgentRuns_ConversationDetailID_LastRunID, @StartingPayload = @MJAIAgentRuns_ConversationDetailID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_ConversationDetailID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_ConversationDetailID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_ConversationDetailID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_ConversationDetailID_OverrideVendorID, @Data = @MJAIAgentRuns_ConversationDetailID_Data, @Verbose = @MJAIAgentRuns_ConversationDetailID_Verbose, @EffortLevel = @MJAIAgentRuns_ConversationDetailID_EffortLevel, @RunName = @MJAIAgentRuns_ConversationDetailID_RunName, @Comments = @MJAIAgentRuns_ConversationDetailID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_ConversationDetailID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_ConversationDetailID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_ConversationDetailID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_ConversationDetailID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_ConversationDetailID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_ConversationDetailID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_ConversationDetailID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_ConversationDetailID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_ConversationDetailID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_ConversationDetailID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_ConversationDetailID_AgentSessionID, @PlanMode = @MJAIAgentRuns_ConversationDetailID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_ConversationDetailID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_ConversationDetailID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_ConversationDetailID_BoundActionParams

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConversationDetailID_cursor INTO @MJAIAgentRuns_ConversationDetailIDID, @MJAIAgentRuns_ConversationDetailID_AgentID, @MJAIAgentRuns_ConversationDetailID_ParentRunID, @MJAIAgentRuns_ConversationDetailID_Status, @MJAIAgentRuns_ConversationDetailID_StartedAt, @MJAIAgentRuns_ConversationDetailID_CompletedAt, @MJAIAgentRuns_ConversationDetailID_Success, @MJAIAgentRuns_ConversationDetailID_ErrorMessage, @MJAIAgentRuns_ConversationDetailID_ConversationID, @MJAIAgentRuns_ConversationDetailID_UserID, @MJAIAgentRuns_ConversationDetailID_Result, @MJAIAgentRuns_ConversationDetailID_AgentState, @MJAIAgentRuns_ConversationDetailID_TotalTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCost, @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConversationDetailID_TotalCostRollup, @MJAIAgentRuns_ConversationDetailID_ConversationDetailID, @MJAIAgentRuns_ConversationDetailID_ConversationDetailSequence, @MJAIAgentRuns_ConversationDetailID_CancellationReason, @MJAIAgentRuns_ConversationDetailID_FinalStep, @MJAIAgentRuns_ConversationDetailID_FinalPayload, @MJAIAgentRuns_ConversationDetailID_Message, @MJAIAgentRuns_ConversationDetailID_LastRunID, @MJAIAgentRuns_ConversationDetailID_StartingPayload, @MJAIAgentRuns_ConversationDetailID_TotalPromptIterations, @MJAIAgentRuns_ConversationDetailID_ConfigurationID, @MJAIAgentRuns_ConversationDetailID_OverrideModelID, @MJAIAgentRuns_ConversationDetailID_OverrideVendorID, @MJAIAgentRuns_ConversationDetailID_Data, @MJAIAgentRuns_ConversationDetailID_Verbose, @MJAIAgentRuns_ConversationDetailID_EffortLevel, @MJAIAgentRuns_ConversationDetailID_RunName, @MJAIAgentRuns_ConversationDetailID_Comments, @MJAIAgentRuns_ConversationDetailID_ScheduledJobRunID, @MJAIAgentRuns_ConversationDetailID_TestRunID, @MJAIAgentRuns_ConversationDetailID_PrimaryScopeEntityID, @MJAIAgentRuns_ConversationDetailID_PrimaryScopeRecordID, @MJAIAgentRuns_ConversationDetailID_SecondaryScopes, @MJAIAgentRuns_ConversationDetailID_ExternalReferenceID, @MJAIAgentRuns_ConversationDetailID_CompanyID, @MJAIAgentRuns_ConversationDetailID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConversationDetailID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConversationDetailID_LastHeartbeatAt, @MJAIAgentRuns_ConversationDetailID_AgentSessionID, @MJAIAgentRuns_ConversationDetailID_PlanMode, @MJAIAgentRuns_ConversationDetailID_ExternalSessionID, @MJAIAgentRuns_ConversationDetailID_ContinuationDepth, @MJAIAgentRuns_ConversationDetailID_BoundActionParams
    END

    CLOSE cascade_update_MJAIAgentRuns_ConversationDetailID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_ConversationDetailID_cursor
    
    -- Cascade update on AgentChannelParticipant using cursor to call spUpdateAgentChannelParticipant
    DECLARE @MJAgentChannelParticipants_LastSeenDetailIDID uniqueidentifier
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_AgentChannelID uniqueidentifier
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_UserID uniqueidentifier
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_AgentID uniqueidentifier
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_Role nvarchar(20)
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_LastSeenDetailID uniqueidentifier
    DECLARE @MJAgentChannelParticipants_LastSeenDetailID_JoinedAt datetimeoffset
    DECLARE cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor CURSOR FOR
        SELECT [ID], [AgentChannelID], [UserID], [AgentID], [Role], [LastSeenDetailID], [JoinedAt]
        FROM [${flyway:defaultSchema}].[AgentChannelParticipant]
        WHERE [LastSeenDetailID] = @ID

    OPEN cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor
    FETCH NEXT FROM cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor INTO @MJAgentChannelParticipants_LastSeenDetailIDID, @MJAgentChannelParticipants_LastSeenDetailID_AgentChannelID, @MJAgentChannelParticipants_LastSeenDetailID_UserID, @MJAgentChannelParticipants_LastSeenDetailID_AgentID, @MJAgentChannelParticipants_LastSeenDetailID_Role, @MJAgentChannelParticipants_LastSeenDetailID_LastSeenDetailID, @MJAgentChannelParticipants_LastSeenDetailID_JoinedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAgentChannelParticipants_LastSeenDetailID_LastSeenDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] @ID = @MJAgentChannelParticipants_LastSeenDetailIDID, @AgentChannelID = @MJAgentChannelParticipants_LastSeenDetailID_AgentChannelID, @UserID = @MJAgentChannelParticipants_LastSeenDetailID_UserID, @AgentID = @MJAgentChannelParticipants_LastSeenDetailID_AgentID, @Role = @MJAgentChannelParticipants_LastSeenDetailID_Role, @LastSeenDetailID_Clear = 1, @LastSeenDetailID = @MJAgentChannelParticipants_LastSeenDetailID_LastSeenDetailID, @JoinedAt = @MJAgentChannelParticipants_LastSeenDetailID_JoinedAt

        FETCH NEXT FROM cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor INTO @MJAgentChannelParticipants_LastSeenDetailIDID, @MJAgentChannelParticipants_LastSeenDetailID_AgentChannelID, @MJAgentChannelParticipants_LastSeenDetailID_UserID, @MJAgentChannelParticipants_LastSeenDetailID_AgentID, @MJAgentChannelParticipants_LastSeenDetailID_Role, @MJAgentChannelParticipants_LastSeenDetailID_LastSeenDetailID, @MJAgentChannelParticipants_LastSeenDetailID_JoinedAt
    END

    CLOSE cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor
    DEALLOCATE cascade_update_MJAgentChannelParticipants_LastSeenDetailID_cursor
    
    -- Cascade delete from ConversationCompactionRun using cursor to call spDeleteConversationCompactionRun
    DECLARE @MJConversationCompactionRuns_ConversationDetailIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationCompactionRun]
        WHERE [ConversationDetailID] = @ID
    
    OPEN cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor INTO @MJConversationCompactionRuns_ConversationDetailIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationCompactionRun] @ID = @MJConversationCompactionRuns_ConversationDetailIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor INTO @MJConversationCompactionRuns_ConversationDetailIDID
    END
    
    CLOSE cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor
    DEALLOCATE cascade_delete_MJConversationCompactionRuns_ConversationDetailID_cursor
    
    -- Cascade delete from ConversationDetailArtifact using cursor to call spDeleteConversationDetailArtifact
    DECLARE @MJConversationDetailArtifacts_ConversationDetailIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationDetailArtifact]
        WHERE [ConversationDetailID] = @ID
    
    OPEN cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor INTO @MJConversationDetailArtifacts_ConversationDetailIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] @ID = @MJConversationDetailArtifacts_ConversationDetailIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor INTO @MJConversationDetailArtifacts_ConversationDetailIDID
    END
    
    CLOSE cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor
    DEALLOCATE cascade_delete_MJConversationDetailArtifacts_ConversationDetailID_cursor
    
    -- Cascade delete from ConversationDetailAttachment using cursor to call spDeleteConversationDetailAttachment
    DECLARE @MJConversationDetailAttachments_ConversationDetailIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationDetailAttachment]
        WHERE [ConversationDetailID] = @ID
    
    OPEN cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor INTO @MJConversationDetailAttachments_ConversationDetailIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] @ID = @MJConversationDetailAttachments_ConversationDetailIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor INTO @MJConversationDetailAttachments_ConversationDetailIDID
    END
    
    CLOSE cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor
    DEALLOCATE cascade_delete_MJConversationDetailAttachments_ConversationDetailID_cursor
    
    -- Cascade delete from ConversationDetailRating using cursor to call spDeleteConversationDetailRating
    DECLARE @MJConversationDetailRatings_ConversationDetailIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationDetailRating]
        WHERE [ConversationDetailID] = @ID
    
    OPEN cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor INTO @MJConversationDetailRatings_ConversationDetailIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationDetailRating] @ID = @MJConversationDetailRatings_ConversationDetailIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor INTO @MJConversationDetailRatings_ConversationDetailIDID
    END
    
    CLOSE cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor
    DEALLOCATE cascade_delete_MJConversationDetailRatings_ConversationDetailID_cursor
    
    -- Cascade update on ConversationDetail using cursor to call spUpdateConversationDetail
    DECLARE @MJConversationDetails_ParentIDID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ConversationID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ExternalID nvarchar(100)
    DECLARE @MJConversationDetails_ParentID_Role nvarchar(20)
    DECLARE @MJConversationDetails_ParentID_Message nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_Error nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_HiddenToUser bit
    DECLARE @MJConversationDetails_ParentID_UserRating int
    DECLARE @MJConversationDetails_ParentID_UserFeedback nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_ReflectionInsights nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_SummaryOfEarlierConversation nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_UserID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ArtifactID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ArtifactVersionID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_CompletionTime bigint
    DECLARE @MJConversationDetails_ParentID_IsPinned bit
    DECLARE @MJConversationDetails_ParentID_ParentID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_AgentID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_Status nvarchar(20)
    DECLARE @MJConversationDetails_ParentID_SuggestedResponses nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_TestRunID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ResponseForm nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_ActionableCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_AutomaticCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_ParentID_OriginalMessageChanged bit
    DECLARE @MJConversationDetails_ParentID_AgentSessionID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_TurnEndedAt datetimeoffset
    DECLARE @MJConversationDetails_ParentID_UtteranceStartMs int
    DECLARE @MJConversationDetails_ParentID_UtteranceEndMs int
    DECLARE @MJConversationDetails_ParentID_MediaType nvarchar(20)
    DECLARE @MJConversationDetails_ParentID_BranchID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_ReplacedAt datetimeoffset
    DECLARE @MJConversationDetails_ParentID_SourceTypeID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_SourceEntityID uniqueidentifier
    DECLARE @MJConversationDetails_ParentID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJConversationDetails_ParentID_cursor CURSOR FOR
        SELECT [ID], [ConversationID], [ExternalID], [Role], [Message], [Error], [HiddenToUser], [UserRating], [UserFeedback], [ReflectionInsights], [SummaryOfEarlierConversation], [UserID], [ArtifactID], [ArtifactVersionID], [CompletionTime], [IsPinned], [ParentID], [AgentID], [Status], [SuggestedResponses], [TestRunID], [ResponseForm], [ActionableCommands], [AutomaticCommands], [OriginalMessageChanged], [AgentSessionID], [TurnEndedAt], [UtteranceStartMs], [UtteranceEndMs], [MediaType], [BranchID], [ReplacedAt], [SourceTypeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[ConversationDetail]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJConversationDetails_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJConversationDetails_ParentID_cursor INTO @MJConversationDetails_ParentIDID, @MJConversationDetails_ParentID_ConversationID, @MJConversationDetails_ParentID_ExternalID, @MJConversationDetails_ParentID_Role, @MJConversationDetails_ParentID_Message, @MJConversationDetails_ParentID_Error, @MJConversationDetails_ParentID_HiddenToUser, @MJConversationDetails_ParentID_UserRating, @MJConversationDetails_ParentID_UserFeedback, @MJConversationDetails_ParentID_ReflectionInsights, @MJConversationDetails_ParentID_SummaryOfEarlierConversation, @MJConversationDetails_ParentID_UserID, @MJConversationDetails_ParentID_ArtifactID, @MJConversationDetails_ParentID_ArtifactVersionID, @MJConversationDetails_ParentID_CompletionTime, @MJConversationDetails_ParentID_IsPinned, @MJConversationDetails_ParentID_ParentID, @MJConversationDetails_ParentID_AgentID, @MJConversationDetails_ParentID_Status, @MJConversationDetails_ParentID_SuggestedResponses, @MJConversationDetails_ParentID_TestRunID, @MJConversationDetails_ParentID_ResponseForm, @MJConversationDetails_ParentID_ActionableCommands, @MJConversationDetails_ParentID_AutomaticCommands, @MJConversationDetails_ParentID_OriginalMessageChanged, @MJConversationDetails_ParentID_AgentSessionID, @MJConversationDetails_ParentID_TurnEndedAt, @MJConversationDetails_ParentID_UtteranceStartMs, @MJConversationDetails_ParentID_UtteranceEndMs, @MJConversationDetails_ParentID_MediaType, @MJConversationDetails_ParentID_BranchID, @MJConversationDetails_ParentID_ReplacedAt, @MJConversationDetails_ParentID_SourceTypeID, @MJConversationDetails_ParentID_SourceEntityID, @MJConversationDetails_ParentID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversationDetails_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversationDetail] @ID = @MJConversationDetails_ParentIDID, @ConversationID = @MJConversationDetails_ParentID_ConversationID, @ExternalID = @MJConversationDetails_ParentID_ExternalID, @Role = @MJConversationDetails_ParentID_Role, @Message = @MJConversationDetails_ParentID_Message, @Error = @MJConversationDetails_ParentID_Error, @HiddenToUser = @MJConversationDetails_ParentID_HiddenToUser, @UserRating = @MJConversationDetails_ParentID_UserRating, @UserFeedback = @MJConversationDetails_ParentID_UserFeedback, @ReflectionInsights = @MJConversationDetails_ParentID_ReflectionInsights, @SummaryOfEarlierConversation = @MJConversationDetails_ParentID_SummaryOfEarlierConversation, @UserID = @MJConversationDetails_ParentID_UserID, @ArtifactID = @MJConversationDetails_ParentID_ArtifactID, @ArtifactVersionID = @MJConversationDetails_ParentID_ArtifactVersionID, @CompletionTime = @MJConversationDetails_ParentID_CompletionTime, @IsPinned = @MJConversationDetails_ParentID_IsPinned, @ParentID_Clear = 1, @ParentID = @MJConversationDetails_ParentID_ParentID, @AgentID = @MJConversationDetails_ParentID_AgentID, @Status = @MJConversationDetails_ParentID_Status, @SuggestedResponses = @MJConversationDetails_ParentID_SuggestedResponses, @TestRunID = @MJConversationDetails_ParentID_TestRunID, @ResponseForm = @MJConversationDetails_ParentID_ResponseForm, @ActionableCommands = @MJConversationDetails_ParentID_ActionableCommands, @AutomaticCommands = @MJConversationDetails_ParentID_AutomaticCommands, @OriginalMessageChanged = @MJConversationDetails_ParentID_OriginalMessageChanged, @AgentSessionID = @MJConversationDetails_ParentID_AgentSessionID, @TurnEndedAt = @MJConversationDetails_ParentID_TurnEndedAt, @UtteranceStartMs = @MJConversationDetails_ParentID_UtteranceStartMs, @UtteranceEndMs = @MJConversationDetails_ParentID_UtteranceEndMs, @MediaType = @MJConversationDetails_ParentID_MediaType, @BranchID = @MJConversationDetails_ParentID_BranchID, @ReplacedAt = @MJConversationDetails_ParentID_ReplacedAt, @SourceTypeID = @MJConversationDetails_ParentID_SourceTypeID, @SourceEntityID = @MJConversationDetails_ParentID_SourceEntityID, @SourceRecordID = @MJConversationDetails_ParentID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJConversationDetails_ParentID_cursor INTO @MJConversationDetails_ParentIDID, @MJConversationDetails_ParentID_ConversationID, @MJConversationDetails_ParentID_ExternalID, @MJConversationDetails_ParentID_Role, @MJConversationDetails_ParentID_Message, @MJConversationDetails_ParentID_Error, @MJConversationDetails_ParentID_HiddenToUser, @MJConversationDetails_ParentID_UserRating, @MJConversationDetails_ParentID_UserFeedback, @MJConversationDetails_ParentID_ReflectionInsights, @MJConversationDetails_ParentID_SummaryOfEarlierConversation, @MJConversationDetails_ParentID_UserID, @MJConversationDetails_ParentID_ArtifactID, @MJConversationDetails_ParentID_ArtifactVersionID, @MJConversationDetails_ParentID_CompletionTime, @MJConversationDetails_ParentID_IsPinned, @MJConversationDetails_ParentID_ParentID, @MJConversationDetails_ParentID_AgentID, @MJConversationDetails_ParentID_Status, @MJConversationDetails_ParentID_SuggestedResponses, @MJConversationDetails_ParentID_TestRunID, @MJConversationDetails_ParentID_ResponseForm, @MJConversationDetails_ParentID_ActionableCommands, @MJConversationDetails_ParentID_AutomaticCommands, @MJConversationDetails_ParentID_OriginalMessageChanged, @MJConversationDetails_ParentID_AgentSessionID, @MJConversationDetails_ParentID_TurnEndedAt, @MJConversationDetails_ParentID_UtteranceStartMs, @MJConversationDetails_ParentID_UtteranceEndMs, @MJConversationDetails_ParentID_MediaType, @MJConversationDetails_ParentID_BranchID, @MJConversationDetails_ParentID_ReplacedAt, @MJConversationDetails_ParentID_SourceTypeID, @MJConversationDetails_ParentID_SourceEntityID, @MJConversationDetails_ParentID_SourceRecordID
    END

    CLOSE cascade_update_MJConversationDetails_ParentID_cursor
    DEALLOCATE cascade_update_MJConversationDetails_ParentID_cursor
    
    -- Cascade update on Task using cursor to call spUpdateTask
    DECLARE @MJTasks_ConversationDetailIDID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_ParentID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_Name nvarchar(255)
    DECLARE @MJTasks_ConversationDetailID_Description nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_TypeID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_EnvironmentID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_ProjectID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_ConversationDetailID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_UserID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_AgentID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_Status nvarchar(50)
    DECLARE @MJTasks_ConversationDetailID_PercentComplete int
    DECLARE @MJTasks_ConversationDetailID_DueAt datetimeoffset
    DECLARE @MJTasks_ConversationDetailID_StartedAt datetimeoffset
    DECLARE @MJTasks_ConversationDetailID_CompletedAt datetimeoffset
    DECLARE @MJTasks_ConversationDetailID_InputPayload nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_OutputPayload nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_AgentRunID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_ClaimedBy nvarchar(100)
    DECLARE @MJTasks_ConversationDetailID_ClaimExpiresAt datetimeoffset
    DECLARE @MJTasks_ConversationDetailID_ActionID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_StepType nvarchar(20)
    DECLARE @MJTasks_ConversationDetailID_PromptID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_Configuration nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_SecurityEnvelope nvarchar(MAX)
    DECLARE @MJTasks_ConversationDetailID_CompensatesTaskID uniqueidentifier
    DECLARE @MJTasks_ConversationDetailID_CorrelationKey nvarchar(400)
    DECLARE @MJTasks_ConversationDetailID_AttemptCount int
    DECLARE @MJTasks_ConversationDetailID_NextAttemptAt datetimeoffset
    DECLARE cascade_update_MJTasks_ConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [ParentID], [Name], [Description], [TypeID], [EnvironmentID], [ProjectID], [ConversationDetailID], [UserID], [AgentID], [Status], [PercentComplete], [DueAt], [StartedAt], [CompletedAt], [InputPayload], [OutputPayload], [ErrorMessage], [AgentRunID], [ClaimedBy], [ClaimExpiresAt], [ActionID], [StepType], [PromptID], [Configuration], [SecurityEnvelope], [CompensatesTaskID], [CorrelationKey], [AttemptCount], [NextAttemptAt]
        FROM [${flyway:defaultSchema}].[Task]
        WHERE [ConversationDetailID] = @ID

    OPEN cascade_update_MJTasks_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJTasks_ConversationDetailID_cursor INTO @MJTasks_ConversationDetailIDID, @MJTasks_ConversationDetailID_ParentID, @MJTasks_ConversationDetailID_Name, @MJTasks_ConversationDetailID_Description, @MJTasks_ConversationDetailID_TypeID, @MJTasks_ConversationDetailID_EnvironmentID, @MJTasks_ConversationDetailID_ProjectID, @MJTasks_ConversationDetailID_ConversationDetailID, @MJTasks_ConversationDetailID_UserID, @MJTasks_ConversationDetailID_AgentID, @MJTasks_ConversationDetailID_Status, @MJTasks_ConversationDetailID_PercentComplete, @MJTasks_ConversationDetailID_DueAt, @MJTasks_ConversationDetailID_StartedAt, @MJTasks_ConversationDetailID_CompletedAt, @MJTasks_ConversationDetailID_InputPayload, @MJTasks_ConversationDetailID_OutputPayload, @MJTasks_ConversationDetailID_ErrorMessage, @MJTasks_ConversationDetailID_AgentRunID, @MJTasks_ConversationDetailID_ClaimedBy, @MJTasks_ConversationDetailID_ClaimExpiresAt, @MJTasks_ConversationDetailID_ActionID, @MJTasks_ConversationDetailID_StepType, @MJTasks_ConversationDetailID_PromptID, @MJTasks_ConversationDetailID_Configuration, @MJTasks_ConversationDetailID_SecurityEnvelope, @MJTasks_ConversationDetailID_CompensatesTaskID, @MJTasks_ConversationDetailID_CorrelationKey, @MJTasks_ConversationDetailID_AttemptCount, @MJTasks_ConversationDetailID_NextAttemptAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTasks_ConversationDetailID_ConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTask] @ID = @MJTasks_ConversationDetailIDID, @ParentID = @MJTasks_ConversationDetailID_ParentID, @Name = @MJTasks_ConversationDetailID_Name, @Description = @MJTasks_ConversationDetailID_Description, @TypeID = @MJTasks_ConversationDetailID_TypeID, @EnvironmentID = @MJTasks_ConversationDetailID_EnvironmentID, @ProjectID = @MJTasks_ConversationDetailID_ProjectID, @ConversationDetailID_Clear = 1, @ConversationDetailID = @MJTasks_ConversationDetailID_ConversationDetailID, @UserID = @MJTasks_ConversationDetailID_UserID, @AgentID = @MJTasks_ConversationDetailID_AgentID, @Status = @MJTasks_ConversationDetailID_Status, @PercentComplete = @MJTasks_ConversationDetailID_PercentComplete, @DueAt = @MJTasks_ConversationDetailID_DueAt, @StartedAt = @MJTasks_ConversationDetailID_StartedAt, @CompletedAt = @MJTasks_ConversationDetailID_CompletedAt, @InputPayload = @MJTasks_ConversationDetailID_InputPayload, @OutputPayload = @MJTasks_ConversationDetailID_OutputPayload, @ErrorMessage = @MJTasks_ConversationDetailID_ErrorMessage, @AgentRunID = @MJTasks_ConversationDetailID_AgentRunID, @ClaimedBy = @MJTasks_ConversationDetailID_ClaimedBy, @ClaimExpiresAt = @MJTasks_ConversationDetailID_ClaimExpiresAt, @ActionID = @MJTasks_ConversationDetailID_ActionID, @StepType = @MJTasks_ConversationDetailID_StepType, @PromptID = @MJTasks_ConversationDetailID_PromptID, @Configuration = @MJTasks_ConversationDetailID_Configuration, @SecurityEnvelope = @MJTasks_ConversationDetailID_SecurityEnvelope, @CompensatesTaskID = @MJTasks_ConversationDetailID_CompensatesTaskID, @CorrelationKey = @MJTasks_ConversationDetailID_CorrelationKey, @AttemptCount = @MJTasks_ConversationDetailID_AttemptCount, @NextAttemptAt = @MJTasks_ConversationDetailID_NextAttemptAt

        FETCH NEXT FROM cascade_update_MJTasks_ConversationDetailID_cursor INTO @MJTasks_ConversationDetailIDID, @MJTasks_ConversationDetailID_ParentID, @MJTasks_ConversationDetailID_Name, @MJTasks_ConversationDetailID_Description, @MJTasks_ConversationDetailID_TypeID, @MJTasks_ConversationDetailID_EnvironmentID, @MJTasks_ConversationDetailID_ProjectID, @MJTasks_ConversationDetailID_ConversationDetailID, @MJTasks_ConversationDetailID_UserID, @MJTasks_ConversationDetailID_AgentID, @MJTasks_ConversationDetailID_Status, @MJTasks_ConversationDetailID_PercentComplete, @MJTasks_ConversationDetailID_DueAt, @MJTasks_ConversationDetailID_StartedAt, @MJTasks_ConversationDetailID_CompletedAt, @MJTasks_ConversationDetailID_InputPayload, @MJTasks_ConversationDetailID_OutputPayload, @MJTasks_ConversationDetailID_ErrorMessage, @MJTasks_ConversationDetailID_AgentRunID, @MJTasks_ConversationDetailID_ClaimedBy, @MJTasks_ConversationDetailID_ClaimExpiresAt, @MJTasks_ConversationDetailID_ActionID, @MJTasks_ConversationDetailID_StepType, @MJTasks_ConversationDetailID_PromptID, @MJTasks_ConversationDetailID_Configuration, @MJTasks_ConversationDetailID_SecurityEnvelope, @MJTasks_ConversationDetailID_CompensatesTaskID, @MJTasks_ConversationDetailID_CorrelationKey, @MJTasks_ConversationDetailID_AttemptCount, @MJTasks_ConversationDetailID_NextAttemptAt
    END

    CLOSE cascade_update_MJTasks_ConversationDetailID_cursor
    DEALLOCATE cascade_update_MJTasks_ConversationDetailID_cursor
    
    -- Cascade update on WorkActivity using cursor to call spUpdateWorkActivity
    DECLARE @MJWorkActivities_ConversationDetailIDID uniqueidentifier
    DECLARE @MJWorkActivities_ConversationDetailID_OwnerUserID uniqueidentifier
    DECLARE @MJWorkActivities_ConversationDetailID_WorkSurfaceTypeID uniqueidentifier
    DECLARE @MJWorkActivities_ConversationDetailID_UserConnectedAccountID uniqueidentifier
    DECLARE @MJWorkActivities_ConversationDetailID_ActivityKind nvarchar(30)
    DECLARE @MJWorkActivities_ConversationDetailID_ExternalItemKey nvarchar(500)
    DECLARE @MJWorkActivities_ConversationDetailID_ExternalThreadKey nvarchar(500)
    DECLARE @MJWorkActivities_ConversationDetailID_ChannelOrFolderKey nvarchar(255)
    DECLARE @MJWorkActivities_ConversationDetailID_SubjectOrTitle nvarchar(500)
    DECLARE @MJWorkActivities_ConversationDetailID_Summary nvarchar(2000)
    DECLARE @MJWorkActivities_ConversationDetailID_ParticipantsJSON nvarchar(MAX)
    DECLARE @MJWorkActivities_ConversationDetailID_OccurredAt datetimeoffset
    DECLARE @MJWorkActivities_ConversationDetailID_DeepLinkURL nvarchar(1000)
    DECLARE @MJWorkActivities_ConversationDetailID_SourceEntityID uniqueidentifier
    DECLARE @MJWorkActivities_ConversationDetailID_SourceRecordID nvarchar(255)
    DECLARE @MJWorkActivities_ConversationDetailID_SensitivityLabel nvarchar(100)
    DECLARE @MJWorkActivities_ConversationDetailID_IsObservedContent bit
    DECLARE @MJWorkActivities_ConversationDetailID_AttentionStatus nvarchar(30)
    DECLARE @MJWorkActivities_ConversationDetailID_SurfacedAt datetimeoffset
    DECLARE @MJWorkActivities_ConversationDetailID_ConversationDetailID uniqueidentifier
    DECLARE cascade_update_MJWorkActivities_ConversationDetailID_cursor CURSOR FOR
        SELECT [ID], [OwnerUserID], [WorkSurfaceTypeID], [UserConnectedAccountID], [ActivityKind], [ExternalItemKey], [ExternalThreadKey], [ChannelOrFolderKey], [SubjectOrTitle], [Summary], [ParticipantsJSON], [OccurredAt], [DeepLinkURL], [SourceEntityID], [SourceRecordID], [SensitivityLabel], [IsObservedContent], [AttentionStatus], [SurfacedAt], [ConversationDetailID]
        FROM [${flyway:defaultSchema}].[WorkActivity]
        WHERE [ConversationDetailID] = @ID

    OPEN cascade_update_MJWorkActivities_ConversationDetailID_cursor
    FETCH NEXT FROM cascade_update_MJWorkActivities_ConversationDetailID_cursor INTO @MJWorkActivities_ConversationDetailIDID, @MJWorkActivities_ConversationDetailID_OwnerUserID, @MJWorkActivities_ConversationDetailID_WorkSurfaceTypeID, @MJWorkActivities_ConversationDetailID_UserConnectedAccountID, @MJWorkActivities_ConversationDetailID_ActivityKind, @MJWorkActivities_ConversationDetailID_ExternalItemKey, @MJWorkActivities_ConversationDetailID_ExternalThreadKey, @MJWorkActivities_ConversationDetailID_ChannelOrFolderKey, @MJWorkActivities_ConversationDetailID_SubjectOrTitle, @MJWorkActivities_ConversationDetailID_Summary, @MJWorkActivities_ConversationDetailID_ParticipantsJSON, @MJWorkActivities_ConversationDetailID_OccurredAt, @MJWorkActivities_ConversationDetailID_DeepLinkURL, @MJWorkActivities_ConversationDetailID_SourceEntityID, @MJWorkActivities_ConversationDetailID_SourceRecordID, @MJWorkActivities_ConversationDetailID_SensitivityLabel, @MJWorkActivities_ConversationDetailID_IsObservedContent, @MJWorkActivities_ConversationDetailID_AttentionStatus, @MJWorkActivities_ConversationDetailID_SurfacedAt, @MJWorkActivities_ConversationDetailID_ConversationDetailID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJWorkActivities_ConversationDetailID_ConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateWorkActivity] @ID = @MJWorkActivities_ConversationDetailIDID, @OwnerUserID = @MJWorkActivities_ConversationDetailID_OwnerUserID, @WorkSurfaceTypeID = @MJWorkActivities_ConversationDetailID_WorkSurfaceTypeID, @UserConnectedAccountID = @MJWorkActivities_ConversationDetailID_UserConnectedAccountID, @ActivityKind = @MJWorkActivities_ConversationDetailID_ActivityKind, @ExternalItemKey = @MJWorkActivities_ConversationDetailID_ExternalItemKey, @ExternalThreadKey = @MJWorkActivities_ConversationDetailID_ExternalThreadKey, @ChannelOrFolderKey = @MJWorkActivities_ConversationDetailID_ChannelOrFolderKey, @SubjectOrTitle = @MJWorkActivities_ConversationDetailID_SubjectOrTitle, @Summary = @MJWorkActivities_ConversationDetailID_Summary, @ParticipantsJSON = @MJWorkActivities_ConversationDetailID_ParticipantsJSON, @OccurredAt = @MJWorkActivities_ConversationDetailID_OccurredAt, @DeepLinkURL = @MJWorkActivities_ConversationDetailID_DeepLinkURL, @SourceEntityID = @MJWorkActivities_ConversationDetailID_SourceEntityID, @SourceRecordID = @MJWorkActivities_ConversationDetailID_SourceRecordID, @SensitivityLabel = @MJWorkActivities_ConversationDetailID_SensitivityLabel, @IsObservedContent = @MJWorkActivities_ConversationDetailID_IsObservedContent, @AttentionStatus = @MJWorkActivities_ConversationDetailID_AttentionStatus, @SurfacedAt = @MJWorkActivities_ConversationDetailID_SurfacedAt, @ConversationDetailID_Clear = 1, @ConversationDetailID = @MJWorkActivities_ConversationDetailID_ConversationDetailID

        FETCH NEXT FROM cascade_update_MJWorkActivities_ConversationDetailID_cursor INTO @MJWorkActivities_ConversationDetailIDID, @MJWorkActivities_ConversationDetailID_OwnerUserID, @MJWorkActivities_ConversationDetailID_WorkSurfaceTypeID, @MJWorkActivities_ConversationDetailID_UserConnectedAccountID, @MJWorkActivities_ConversationDetailID_ActivityKind, @MJWorkActivities_ConversationDetailID_ExternalItemKey, @MJWorkActivities_ConversationDetailID_ExternalThreadKey, @MJWorkActivities_ConversationDetailID_ChannelOrFolderKey, @MJWorkActivities_ConversationDetailID_SubjectOrTitle, @MJWorkActivities_ConversationDetailID_Summary, @MJWorkActivities_ConversationDetailID_ParticipantsJSON, @MJWorkActivities_ConversationDetailID_OccurredAt, @MJWorkActivities_ConversationDetailID_DeepLinkURL, @MJWorkActivities_ConversationDetailID_SourceEntityID, @MJWorkActivities_ConversationDetailID_SourceRecordID, @MJWorkActivities_ConversationDetailID_SensitivityLabel, @MJWorkActivities_ConversationDetailID_IsObservedContent, @MJWorkActivities_ConversationDetailID_AttentionStatus, @MJWorkActivities_ConversationDetailID_SurfacedAt, @MJWorkActivities_ConversationDetailID_ConversationDetailID
    END

    CLOSE cascade_update_MJWorkActivities_ConversationDetailID_cursor
    DEALLOCATE cascade_update_MJWorkActivities_ConversationDetailID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[ConversationDetail]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] TO [cdp_UI];

/* spDelete Permissions for MJ: Conversation Details */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] TO [cdp_UI];

/* SQL text to insert 6 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9f57d26c-260e-43df-a41e-c0d3e6f17782' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'User')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9f57d26c-260e-43df-a41e-c0d3e6f17782',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8a6ec2c2-892f-41aa-9ec6-a86f7c6dce58' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'WorkSurfaceType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8a6ec2c2-892f-41aa-9ec6-a86f7c6dce58',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'WorkSurfaceType',
            'Work Surface Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '988fed5c-ffc2-4b3d-9876-c06ec2eb71fc' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'OwnerUser')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '988fed5c-ffc2-4b3d-9876-c06ec2eb71fc',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '07823eb7-0068-499b-ad28-8ae652616eeb' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'WorkSurfaceType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '07823eb7-0068-499b-ad28-8ae652616eeb',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'WorkSurfaceType',
            'Work Surface Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ca1b165f-d489-49c8-958a-a67d2ced0974' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'SourceEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ca1b165f-d489-49c8-958a-a67d2ced0974',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'SourceEntity',
            'Source Entity',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6f778f5a-f3a4-4876-afb4-f26d5fd24b19' OR (EntityID = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND Name = 'ConversationDetail')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6f778f5a-f3a4-4876-afb4-f26d5fd24b19',
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2', -- Entity: MJ: Work Activities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'),
            'ConversationDetail',
            'Conversation Detail',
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

/* SQL text to sync entity indexes (7 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '168e00d6-97f0-449e-8893-00425d8a17af', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_AUTO_MJ_FKEY_WorkActivity_ConversationDetailID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_ConversationDetailID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '127a934f-ce4d-4f58-ab2e-54f05298843f', ei.[ID], '7B15A6D5-A0F7-4CB4-BDF4-9FB79F63EBFD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_ConversationDetailID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8b37bfe7-500b-4353-9e5a-5418f7917b76', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_AUTO_MJ_FKEY_WorkActivity_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '12a65abe-be4b-4c73-bc8a-1545eb88a962', ei.[ID], '605142C9-F995-419C-B235-E17980906F83', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_SourceEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8d94285a-2514-4518-828f-981df8e362fe', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_AUTO_MJ_FKEY_WorkActivity_UserConnectedAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_UserConnectedAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5f211dc8-0a13-4fd5-8673-db938f185769', ei.[ID], '9C0F8FDB-3954-412F-9197-E42120A91E00', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_UserConnectedAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'adebaedd-6850-475d-91ef-b269ba447399', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', 'IDX_AUTO_MJ_FKEY_WorkActivity_WorkSurfaceTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_WorkSurfaceTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '46c41324-0bf4-42d9-95c4-2288101e5b41', ei.[ID], '8DA1782F-3EE9-45FA-B218-03C76C9408B3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_WorkActivity_WorkSurfaceTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '34fefa4f-7aad-4494-89df-9c1263bf26f3', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '97dc384c-fd1f-4c2d-b539-456eb42ea821', ei.[ID], '240E6C41-F7B7-4E3A-B347-DC8D0A7F1AA8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9e167cf6-f465-4465-8ad3-c95696532d9c', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9ae8acd4-6afa-4490-bf20-15ded6f95774', ei.[ID], 'DA2C9ECB-CAA9-4928-BE8B-0E15C760434B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c5247bbd-a019-4196-958e-ca45af1fd561', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'eb15be69-d703-4d35-b2b9-237e42d3ce02', ei.[ID], 'F08FFF39-7950-42AE-A8A9-211882A8E4EC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

-- -----------------------------------------------------------------------------
-- D5 Defense-in-Depth: Zero unfiltered Developer/Integration DB grants on
-- owner-only sensitive Work Surface Preferences and Work Activities.
-- -----------------------------------------------------------------------------
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] FROM [cdp_Developer], [cdp_Integration];
GO
