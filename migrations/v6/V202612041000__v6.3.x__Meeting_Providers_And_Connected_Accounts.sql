-- =============================================================================
-- Chief of Staff Workstream D & E (6-pre-sources): Unified Meeting Provider
-- Registry, Transcript Platform Deduplication Columns, and Per-User Connected
-- Accounts (MJ Core — MJ PR #7139 Sections 8 & 8A)
--
-- 1. MeetingProvider (MJ: Meeting Providers):
--    Shared registry for meeting platforms (Zoom, Microsoft Teams, Google Meet)
--    seeded with fixed IDs in metadata/meeting-providers/. Holds both per-user
--    OAuth and organization-wide credential types, settings schema,
--    TranscriptDriverClass, and SupportsTranscriptReadyNotification.
--    (MeetingDriverClass is deferred to Wave 8.)
-- 2. UserConnectedAccount (MJ: User Connected Accounts):
--    Per-user connected account metadata (one connection per user & provider:
--    Microsoft 365, Google, Slack, Zoom), owner-only under Native DB RLS.
-- 3. UserConnectedAccountToken (MJ: User Connected Account Tokens):
--    1:1 encrypted secret payload (Encrypt=1 via Base Encryption Key,
--    AllowCreateAPI/UpdateAPI/DeleteAPI/UserSearchAPI/Caching/TrackRecordChanges=0,
--    AllowDecryptInAPI=0, SendEncryptedValue=0, zero non-System DB/entity grants,
--    fail-closed GraphQL/PreRunView/InnerLoad guards, strict-deny Native DB RLS,
--    ON DELETE CASCADE + unconditional purge on disconnect).
-- 4. Transcript additive columns:
--    Nullable MeetingProviderID (FK -> MeetingProvider) and server-set
--    ExternalTranscriptKey with filtered unique index when both are set.
-- 5. DB-layer immutable ownership triggers for UserConnectedAccount,
--    UserConnectedAccountToken, and updated Transcript trigger guarding
--    MeetingProviderID / ExternalTranscriptKey.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. MeetingProvider (Unified Meeting Platform Registry)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[MeetingProvider] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_MeetingProvider_ID] DEFAULT NEWSEQUENTIALID(),
    [Code] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Name] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IconClass] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConnectedAccountProvider] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [UserCredentialTypeID] UNIQUEIDENTIFIER NULL,
    [OrgCredentialTypeID] UNIQUEIDENTIFIER NULL,
    [OrgCredentialID] UNIQUEIDENTIFIER NULL,
    [ConfigSchema] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DefaultConfiguration] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [TranscriptDriverClass] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SupportsTranscriptReadyNotification] BIT NOT NULL
        CONSTRAINT [DF_MeetingProvider_SupportsTranscriptReadyNotification] DEFAULT 0,
    [IsActive] BIT NOT NULL
        CONSTRAINT [DF_MeetingProvider_IsActive] DEFAULT 1,
    CONSTRAINT [PK_MeetingProvider] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_MeetingProvider_Code] UNIQUE ([Code]),
    CONSTRAINT [UQ_MeetingProvider_Name] UNIQUE ([Name]),
    CONSTRAINT [FK_MeetingProvider_UserCredentialType]
        FOREIGN KEY ([UserCredentialTypeID]) REFERENCES [${flyway:defaultSchema}].[CredentialType]([ID]),
    CONSTRAINT [FK_MeetingProvider_OrgCredentialType]
        FOREIGN KEY ([OrgCredentialTypeID]) REFERENCES [${flyway:defaultSchema}].[CredentialType]([ID]),
    CONSTRAINT [FK_MeetingProvider_OrgCredential]
        FOREIGN KEY ([OrgCredentialID]) REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [CK_MeetingProvider_ConnectedAccountProvider]
        CHECK ([ConnectedAccountProvider] IS NULL OR [ConnectedAccountProvider] IN (N'Microsoft 365', N'Google', N'Slack', N'Zoom'))
);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Unified registry of supported meeting platforms (Zoom, Microsoft Teams, Google Meet) holding per-user and organization-wide credential types, settings schema, and capability driver keys.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Unique stable code identifying the meeting provider (for example Zoom, Teams, GoogleMeet).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'Code';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-readable display name of the meeting platform.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional description of the meeting provider, prerequisites, and supported capabilities.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Font Awesome icon class displayed in UI surfaces for this meeting provider.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'IconClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provider key in UserConnectedAccount used to resolve a caller''s per-user OAuth connection (for example Microsoft 365 for Teams, Google for Google Meet, Zoom for Zoom).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'ConnectedAccountProvider';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'CredentialType defining the per-user OAuth sign-in schema for this meeting provider.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'UserCredentialTypeID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'CredentialType defining the administrator-configured organization-wide credential schema (Zoom Server-to-Server OAuth, Microsoft Graph application permissions, Google Workspace domain-wide delegation).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'OrgCredentialTypeID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional MJ: Credentials record supplying the organization-wide credential when configured by an administrator.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'OrgCredentialID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON Schema describing non-secret provider configuration options.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'ConfigSchema';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Default JSON configuration for this meeting provider.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'DefaultConfiguration';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'ClassFactory key registered under BaseTranscriptSource for retrieving transcripts from this meeting platform.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'TranscriptDriverClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this platform supports push notifications when a meeting transcript becomes ready.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'SupportsTranscriptReadyNotification';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this meeting provider is active and available for use.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'MeetingProvider', @level2type=N'COLUMN', @level2name=N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 2. UserConnectedAccount (Per-User Connected Account Metadata)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserConnectedAccount] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserConnectedAccount_ID] DEFAULT NEWSEQUENTIALID(),
    [UserID] UNIQUEIDENTIFIER NOT NULL,
    [Provider] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ExternalAccountID] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ExternalEmail] NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DisplayName] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [TenantID] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [GrantedScopes] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Status] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserConnectedAccount_Status] DEFAULT N'Connected',
    [ConnectedAt] DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_UserConnectedAccount_ConnectedAt] DEFAULT SYSDATETIMEOFFSET(),
    [LastRefreshedAt] DATETIMEOFFSET NULL,
    [ExpiresAt] DATETIMEOFFSET NULL,
    [LastError] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DisconnectedAt] DATETIMEOFFSET NULL,
    CONSTRAINT [PK_UserConnectedAccount] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_UserConnectedAccount_User_Provider] UNIQUE ([UserID], [Provider]),
    CONSTRAINT [FK_UserConnectedAccount_User]
        FOREIGN KEY ([UserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_UserConnectedAccount_Provider]
        CHECK ([Provider] IN (N'Microsoft 365', N'Google', N'Slack', N'Zoom')),
    CONSTRAINT [CK_UserConnectedAccount_Status]
        CHECK ([Status] IN (N'Connected', N'Expired', N'Revoked', N'Error', N'Disconnected'))
);
GO

CREATE NONCLUSTERED INDEX [IDX_UserConnectedAccount_UserID_Status]
    ON [${flyway:defaultSchema}].[UserConnectedAccount] ([UserID], [Status]);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Per-user connected external account metadata (one connection per user and provider: Microsoft 365, Google, Slack, Zoom). Protected by owner-only Native DB RLS; secret OAuth tokens live strictly in UserConnectedAccountToken with zero API read grants.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'MemberJunction user who owns this connected account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'UserID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'External identity and collaboration provider (Microsoft 365, Google, Slack, or Zoom).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'Provider';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provider-assigned account or subject identifier.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'ExternalAccountID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Email address associated with the connected external account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'ExternalEmail';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-readable label for the connected external account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'DisplayName';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'External workspace, organization, or tenant identifier (for example Azure AD tenant ID or Slack workspace ID).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'TenantID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Space-delimited or JSON list of OAuth scopes granted by the user.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'GrantedScopes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Current connection lifecycle status (Connected, Expired, Revoked, Error, or Disconnected).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'Status';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp when the user completed connecting this account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'ConnectedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp of the most recent OAuth token refresh.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'LastRefreshedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Access token expiration timestamp.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'ExpiresAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Last non-secret error message recorded during token refresh or verification.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'LastError';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp when the user disconnected this account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'DisconnectedAt';
GO

-- -----------------------------------------------------------------------------
-- 3. UserConnectedAccountToken (Server-Only Encrypted Token Vault, Zero API Read)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserConnectedAccountToken_ID] DEFAULT NEWSEQUENTIALID(),
    [UserConnectedAccountID] UNIQUEIDENTIFIER NOT NULL,
    [EncryptedTokenJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [TokenType] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserConnectedAccountToken_TokenType] DEFAULT N'Bearer',
    [RefreshCount] INT NOT NULL
        CONSTRAINT [DF_UserConnectedAccountToken_RefreshCount] DEFAULT 0,
    [LastRefreshedAt] DATETIMEOFFSET NULL,
    CONSTRAINT [PK_UserConnectedAccountToken] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_UserConnectedAccountToken_Account] UNIQUE ([UserConnectedAccountID]),
    CONSTRAINT [FK_UserConnectedAccountToken_Account]
        FOREIGN KEY ([UserConnectedAccountID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID]) ON DELETE CASCADE,
    CONSTRAINT [CK_UserConnectedAccountToken_RefreshCount]
        CHECK ([RefreshCount] >= 0)
);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-only encrypted OAuth token vault for UserConnectedAccount. Encrypted at rest via MJ EncryptionEngine, excluded from APIs and caching, zero non-System permissions, strict-deny Native DB RLS, and deleted unconditionally on disconnect.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'1:1 parent UserConnectedAccount record (ON DELETE CASCADE).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken', @level2type=N'COLUMN', @level2name=N'UserConnectedAccountID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Encrypted JSON payload holding OAuth access/refresh tokens via MJ Base Encryption Key. Never exposed to API clients or any non-System role.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken', @level2type=N'COLUMN', @level2name=N'EncryptedTokenJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'OAuth token type (for example Bearer).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken', @level2type=N'COLUMN', @level2name=N'TokenType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Total number of times the token has been refreshed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken', @level2type=N'COLUMN', @level2name=N'RefreshCount';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Timestamp when the token payload was last refreshed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountToken', @level2type=N'COLUMN', @level2name=N'LastRefreshedAt';
GO

-- -----------------------------------------------------------------------------
-- 4. Transcript: Nullable MeetingProviderID & Server-Set ExternalTranscriptKey
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[Transcript]
    ADD [MeetingProviderID] UNIQUEIDENTIFIER NULL,
        [ExternalTranscriptKey] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[Transcript]
    ADD CONSTRAINT [FK_Transcript_MeetingProvider]
        FOREIGN KEY ([MeetingProviderID]) REFERENCES [${flyway:defaultSchema}].[MeetingProvider]([ID]);
GO

SET QUOTED_IDENTIFIER ON;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_Transcript_MeetingProvider_ExternalKey]
    ON [${flyway:defaultSchema}].[Transcript] ([MeetingProviderID], [ExternalTranscriptKey])
    WHERE [MeetingProviderID] IS NOT NULL AND [ExternalTranscriptKey] IS NOT NULL;
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional MeetingProvider that produced this transcript (NULL for local notetaker captures and attached files).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'Transcript', @level2type=N'COLUMN', @level2name=N'MeetingProviderID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Server-set provider-unique key identifying the external transcript (unique with MeetingProviderID when both are set for idempotent retrieval).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'Transcript', @level2type=N'COLUMN', @level2name=N'ExternalTranscriptKey';
GO

-- -----------------------------------------------------------------------------
-- 5. DB-Layer Immutable Ownership & Server-Set Guards (3VL-Safe)
-- -----------------------------------------------------------------------------
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ImmutableOwnership]
ON [${flyway:defaultSchema}].[Transcript]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([OwnerUserID]) OR UPDATE([MeetingProviderID]) OR UPDATE([ExternalTranscriptKey])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[OwnerUserID] <> d.[OwnerUserID] OR (i.[OwnerUserID] IS NULL AND d.[OwnerUserID] IS NOT NULL) OR (i.[OwnerUserID] IS NOT NULL AND d.[OwnerUserID] IS NULL))
           OR (i.[MeetingProviderID] <> d.[MeetingProviderID] OR (i.[MeetingProviderID] IS NULL AND d.[MeetingProviderID] IS NOT NULL) OR (i.[MeetingProviderID] IS NOT NULL AND d.[MeetingProviderID] IS NULL))
           OR (i.[ExternalTranscriptKey] <> d.[ExternalTranscriptKey] OR (i.[ExternalTranscriptKey] IS NULL AND d.[ExternalTranscriptKey] IS NOT NULL) OR (i.[ExternalTranscriptKey] IS NOT NULL AND d.[ExternalTranscriptKey] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or server-set provider key columns on Transcript cannot be modified.', 1;
    END
END
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccount_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([UserID]) OR UPDATE([Provider])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (i.[Provider] <> d.[Provider] OR (i.[Provider] IS NULL AND d.[Provider] IS NOT NULL) OR (i.[Provider] IS NOT NULL AND d.[Provider] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or provider columns on UserConnectedAccount cannot be modified.', 1;
    END
END
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccountToken_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccountToken]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([UserConnectedAccountID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserConnectedAccountID] <> d.[UserConnectedAccountID] OR (i.[UserConnectedAccountID] IS NULL AND d.[UserConnectedAccountID] IS NOT NULL) OR (i.[UserConnectedAccountID] IS NOT NULL AND d.[UserConnectedAccountID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column UserConnectedAccountID on UserConnectedAccountToken cannot be modified.', 1;
    END
END
GO



















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================

/* SQL generated to create new entity MJ: Meeting Providers */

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
         '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9',
         'MJ: Meeting Providers',
         'Meeting Providers',
         'Unified registry of supported meeting platforms (Zoom, Microsoft Teams, Google Meet) holding per-user and organization-wide credential types, settings schema, and capability driver keys.',
         NULL,
         'MeetingProvider',
         'vwMeetingProviders',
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

/* SQL generated to add entity MJ: Meeting Providers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Meeting Providers for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Providers for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Providers for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: User Connected Accounts */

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
         'b37e9516-3933-4b91-899b-9b192f025c71',
         'MJ: User Connected Accounts',
         'User Connected Accounts',
         'Per-user connected external account metadata (one connection per user and provider: Microsoft 365, Google, Slack, Zoom). Protected by owner-only Native DB RLS; secret OAuth tokens live strictly in UserConnectedAccountToken with zero API read grants.',
         NULL,
         'UserConnectedAccount',
         'vwUserConnectedAccounts',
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

/* SQL generated to add entity MJ: User Connected Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'b37e9516-3933-4b91-899b-9b192f025c71', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Connected Accounts for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Accounts for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Accounts for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: User Connected Account Tokens */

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
         '8ef0dde3-1b26-4be7-8b63-8819f5df9fad',
         'MJ: User Connected Account Tokens',
         'User Connected Account Tokens',
         'Server-only encrypted OAuth token vault for UserConnectedAccount. Encrypted at rest via MJ EncryptionEngine, excluded from APIs and caching, zero non-System permissions, strict-deny Native DB RLS, and deleted unconditionally on disconnect.',
         NULL,
         'UserConnectedAccountToken',
         'vwUserConnectedAccountTokens',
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

/* SQL generated to add entity MJ: User Connected Account Tokens to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '8ef0dde3-1b26-4be7-8b63-8819f5df9fad', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
UPDATE [${flyway:defaultSchema}].[MeetingProvider] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ADD CONSTRAINT [DF___mj_MeetingProvider___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
UPDATE [${flyway:defaultSchema}].[MeetingProvider] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProvider */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProvider] ADD CONSTRAINT [DF___mj_MeetingProvider___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountToken] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ADD CONSTRAINT [DF___mj_UserConnectedAccountToken___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountToken] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountToken */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountToken] ADD CONSTRAINT [DF___mj_UserConnectedAccountToken___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccount] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ADD CONSTRAINT [DF___mj_UserConnectedAccount___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccount] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccount */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount] ADD CONSTRAINT [DF___mj_UserConnectedAccount___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 42 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c7dec37-3389-4ecd-b03a-8868e9b6abec' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7c7dec37-3389-4ecd-b03a-8868e9b6abec',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd7deb30f-25f0-4686-9d25-d0ffbfe997df' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'Code')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd7deb30f-25f0-4686-9d25-d0ffbfe997df',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'Code',
            'Code',
            'Unique stable code identifying the meeting provider (for example Zoom, Teams, GoogleMeet).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7965a005-d597-47af-9e50-8e601fbbb083' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'Name')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7965a005-d597-47af-9e50-8e601fbbb083',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'Name',
            'Name',
            'Human-readable display name of the meeting platform.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '56be9a11-6081-4b8d-9c51-f098f9a8cced' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'Description')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '56be9a11-6081-4b8d-9c51-f098f9a8cced',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'Description',
            'Description',
            'Optional description of the meeting provider, prerequisites, and supported capabilities.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '748adf26-a9ef-44cf-957b-b09a589d9f5e' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'IconClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '748adf26-a9ef-44cf-957b-b09a589d9f5e',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'IconClass',
            'Icon Class',
            'Font Awesome icon class displayed in UI surfaces for this meeting provider.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '370aa19d-bb38-4db7-81a1-6b7a590180e9' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'ConnectedAccountProvider')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '370aa19d-bb38-4db7-81a1-6b7a590180e9',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'ConnectedAccountProvider',
            'Connected Account Provider',
            'Provider key in UserConnectedAccount used to resolve a caller''s per-user OAuth connection (for example Microsoft 365 for Teams, Google for Google Meet, Zoom for Zoom).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f987b43f-6a72-480d-840a-90c5a11a0ed3' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'UserCredentialTypeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f987b43f-6a72-480d-840a-90c5a11a0ed3',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'UserCredentialTypeID',
            'User Credential Type ID',
            'CredentialType defining the per-user OAuth sign-in schema for this meeting provider.',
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
            'D512FF2E-A140-45A2-979A-20657AB77137',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5d4f302a-a977-4d82-a322-3e28c7daf9ca' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'OrgCredentialTypeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5d4f302a-a977-4d82-a322-3e28c7daf9ca',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'OrgCredentialTypeID',
            'Org Credential Type ID',
            'CredentialType defining the administrator-configured organization-wide credential schema (Zoom Server-to-Server OAuth, Microsoft Graph application permissions, Google Workspace domain-wide delegation).',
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
            'D512FF2E-A140-45A2-979A-20657AB77137',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '364ca8c4-0792-4add-93d0-76c4f2f08d3e' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'OrgCredentialID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '364ca8c4-0792-4add-93d0-76c4f2f08d3e',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'OrgCredentialID',
            'Org Credential ID',
            'Optional MJ: Credentials record supplying the organization-wide credential when configured by an administrator.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '17b19cbe-7bdd-4641-8c7d-e9611cf51787' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'ConfigSchema')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '17b19cbe-7bdd-4641-8c7d-e9611cf51787',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'ConfigSchema',
            'Config Schema',
            'JSON Schema describing non-secret provider configuration options.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '88cca6e3-5f26-4ee6-bfe6-f9c6b4ba7b47' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'DefaultConfiguration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '88cca6e3-5f26-4ee6-bfe6-f9c6b4ba7b47',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'DefaultConfiguration',
            'Default Configuration',
            'Default JSON configuration for this meeting provider.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cec800ee-5bb4-49a9-9951-b7c8a75377e7' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'TranscriptDriverClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'cec800ee-5bb4-49a9-9951-b7c8a75377e7',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'TranscriptDriverClass',
            'Transcript Driver Class',
            'ClassFactory key registered under BaseTranscriptSource for retrieving transcripts from this meeting platform.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3bc2f2aa-835c-4572-8ffc-9da92b6b7430' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'SupportsTranscriptReadyNotification')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3bc2f2aa-835c-4572-8ffc-9da92b6b7430',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'SupportsTranscriptReadyNotification',
            'Supports Transcript Ready Notification',
            'Whether this platform supports push notifications when a meeting transcript becomes ready.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '36345552-c7a0-49ed-ba23-94e6815d1148' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'IsActive')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '36345552-c7a0-49ed-ba23-94e6815d1148',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'IsActive',
            'Is Active',
            'Whether this meeting provider is active and available for use.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dd07478b-9aef-4a5d-8cb3-f2dfb60083f3' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'dd07478b-9aef-4a5d-8cb3-f2dfb60083f3',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '13df36a1-b13d-4fae-aa99-479a05dcfa18' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '13df36a1-b13d-4fae-aa99-479a05dcfa18',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd231d3be-8b5e-45ca-aa69-f600698520c8' OR (EntityID = '639299CB-831A-4673-8F6E-7366F6986ACD' AND Name = 'MeetingProviderID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd231d3be-8b5e-45ca-aa69-f600698520c8',
            '639299CB-831A-4673-8F6E-7366F6986ACD', -- Entity: MJ: Transcripts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD'),
            'MeetingProviderID',
            'Meeting Provider ID',
            'Optional MeetingProvider that produced this transcript (NULL for local notetaker captures and attached files).',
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
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '837665de-6ce9-4a9b-82c4-494215cdc11d' OR (EntityID = '639299CB-831A-4673-8F6E-7366F6986ACD' AND Name = 'ExternalTranscriptKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '837665de-6ce9-4a9b-82c4-494215cdc11d',
            '639299CB-831A-4673-8F6E-7366F6986ACD', -- Entity: MJ: Transcripts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD'),
            'ExternalTranscriptKey',
            'External Transcript Key',
            'Server-set provider-unique key identifying the external transcript (unique with MeetingProviderID when both are set for idempotent retrieval).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6f5bcc2f-ab74-4e17-8133-eb6e6037c948' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6f5bcc2f-ab74-4e17-8133-eb6e6037c948',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6f209c63-43b3-4f1a-94a5-579ab343e4f2' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'UserConnectedAccountID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6f209c63-43b3-4f1a-94a5-579ab343e4f2',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
            'UserConnectedAccountID',
            'User Connected Account ID',
            '1:1 parent UserConnectedAccount record (ON DELETE CASCADE).',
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
            'B37E9516-3933-4B91-899B-9B192F025C71',
            'ID',
            0,
            0,
            1,
            0,
            0,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd31f798b-e766-4523-b8d6-b6d47192a7d1' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'EncryptedTokenJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd31f798b-e766-4523-b8d6-b6d47192a7d1',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
            'EncryptedTokenJSON',
            'Encrypted Token JSON',
            'Encrypted JSON payload holding OAuth access/refresh tokens via MJ Base Encryption Key. Never exposed to API clients or any non-System role.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e51e4101-1893-4f9f-980f-f4c472e8648f' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'TokenType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e51e4101-1893-4f9f-980f-f4c472e8648f',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
            'TokenType',
            'Token Type',
            'OAuth token type (for example Bearer).',
            'nvarchar',
            100,
            0,
            0,
            0,
            'Bearer',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6e8d778c-1b8e-4b70-8ff0-3692847da416' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'RefreshCount')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6e8d778c-1b8e-4b70-8ff0-3692847da416',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
            'RefreshCount',
            'Refresh Count',
            'Total number of times the token has been refreshed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fbff2923-4776-4e3f-ba07-94951ace10b3' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = 'LastRefreshedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fbff2923-4776-4e3f-ba07-94951ace10b3',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
            'LastRefreshedAt',
            'Last Refreshed At',
            'Timestamp when the token payload was last refreshed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5037eb17-deac-45c7-82d9-504ca0b3a18e' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5037eb17-deac-45c7-82d9-504ca0b3a18e',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6365c4a8-9e0b-45d0-87b6-d1e3882b28af' OR (EntityID = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6365c4a8-9e0b-45d0-87b6-d1e3882b28af',
            '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', -- Entity: MJ: User Connected Account Tokens
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '457e1569-fab4-4fbb-8dc2-80f2827fbd6b' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '457e1569-fab4-4fbb-8dc2-80f2827fbd6b',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '27aa51bb-1c72-49d2-b989-a33d8494598d' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'UserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '27aa51bb-1c72-49d2-b989-a33d8494598d',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'UserID',
            'User ID',
            'MemberJunction user who owns this connected account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '88122bfa-e38e-4dcd-b81f-81ae575df480' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'Provider')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '88122bfa-e38e-4dcd-b81f-81ae575df480',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'Provider',
            'Provider',
            'External identity and collaboration provider (Microsoft 365, Google, Slack, or Zoom).',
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
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22403823-2228-4025-8072-015834bf6b6a' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'ExternalAccountID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '22403823-2228-4025-8072-015834bf6b6a',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'ExternalAccountID',
            'External Account ID',
            'Provider-assigned account or subject identifier.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ea0f0a2e-29b6-409a-a5fd-351898155d1b' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'ExternalEmail')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ea0f0a2e-29b6-409a-a5fd-351898155d1b',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'ExternalEmail',
            'External Email',
            'Email address associated with the connected external account.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'acb40724-8df6-4b54-94c8-3227a5c9c833' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'DisplayName')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'acb40724-8df6-4b54-94c8-3227a5c9c833',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'DisplayName',
            'Display Name',
            'Human-readable label for the connected external account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5cc8438d-47d2-4b49-a17e-cdbb1f216a81' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'TenantID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5cc8438d-47d2-4b49-a17e-cdbb1f216a81',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'TenantID',
            'Tenant ID',
            'External workspace, organization, or tenant identifier (for example Azure AD tenant ID or Slack workspace ID).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bba3c6fc-5c4e-4a11-9b7f-2a0802be6f06' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'GrantedScopes')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bba3c6fc-5c4e-4a11-9b7f-2a0802be6f06',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'GrantedScopes',
            'Granted Scopes',
            'Space-delimited or JSON list of OAuth scopes granted by the user.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6655850-b145-4a70-85c8-18c3625ad507' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'Status')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b6655850-b145-4a70-85c8-18c3625ad507',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'Status',
            'Status',
            'Current connection lifecycle status (Connected, Expired, Revoked, Error, or Disconnected).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Connected',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd4b53278-558f-4e8a-a818-6ba3aa26a303' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'ConnectedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd4b53278-558f-4e8a-a818-6ba3aa26a303',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'ConnectedAt',
            'Connected At',
            'Timestamp when the user completed connecting this account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '23d4530a-e399-408d-9d79-e0eb97818640' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'LastRefreshedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '23d4530a-e399-408d-9d79-e0eb97818640',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'LastRefreshedAt',
            'Last Refreshed At',
            'Timestamp of the most recent OAuth token refresh.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ebaa404e-9321-42be-9497-8bee985f7d49' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'ExpiresAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ebaa404e-9321-42be-9497-8bee985f7d49',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'ExpiresAt',
            'Expires At',
            'Access token expiration timestamp.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '85473ebc-fbc7-44e9-9530-6f86b4db5e77' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'LastError')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '85473ebc-fbc7-44e9-9530-6f86b4db5e77',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'LastError',
            'Last Error',
            'Last non-secret error message recorded during token refresh or verification.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4740a95-08de-4478-a080-a028d6f075fb' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'DisconnectedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b4740a95-08de-4478-a080-a028d6f075fb',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'DisconnectedAt',
            'Disconnected At',
            'Timestamp when the user disconnected this account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4646c316-cbdf-4466-ab9a-7b2e9c9ab3fa' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4646c316-cbdf-4466-ab9a-7b2e9c9ab3fa',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5b81cca0-43c3-4a0d-902a-a5e942ec2aa8' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5b81cca0-43c3-4a0d-902a-a5e942ec2aa8',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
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

/* SQL text to sync entity unique keys (5 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('f16903ea-66f2-42f9-bca3-56bdff4ed630', '639299CB-831A-4673-8F6E-7366F6986ACD', 'UX_Transcript_MeetingProvider_ExternalKey', 'MeetingProviderID,ExternalTranscriptKey', '([MeetingProviderID] IS NOT NULL AND [ExternalTranscriptKey] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a584e38d-d5bf-4ff1-a43b-c15e103d579d', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UQ_MeetingProvider_Code', 'Code', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('fcac91b1-c917-42fe-9e59-0d2b83313d7e', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UQ_MeetingProvider_Name', 'Name', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('16fcd80c-291a-4d18-8f44-3f11b9ae1794', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', 'UQ_UserConnectedAccountToken_Account', 'UserConnectedAccountID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('0ee0addc-5dec-4b0e-9716-ee91b2e87171', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_User_Provider', 'UserID,Provider', NULL);

/* SQL text to sync entity indexes (9 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '27f86601-1cc8-4804-a023-8dd68adcf727', '639299CB-831A-4673-8F6E-7366F6986ACD', 'UX_Transcript_MeetingProvider_ExternalKey', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([MeetingProviderID] IS NOT NULL AND [ExternalTranscriptKey] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND existing.[Name] = 'UX_Transcript_MeetingProvider_ExternalKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '985ecea1-964a-4bb9-bb05-f8bc498a6ad0', ei.[ID], 'D231D3BE-8B5E-45CA-AA69-F600698520C8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND ei.[Name] = 'UX_Transcript_MeetingProvider_ExternalKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6b273f08-ab9e-47d2-a650-3529de90db07', ei.[ID], '837665DE-6CE9-4A9B-82C4-494215CDC11D', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND ei.[Name] = 'UX_Transcript_MeetingProvider_ExternalKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'fd98b7a3-5ae1-4267-a82e-8928ffb50333', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'PK_MeetingProvider', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'PK_MeetingProvider');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '227eaa74-739b-4196-b0a1-e97d3ee70639', ei.[ID], '7C7DEC37-3389-4ECD-B03A-8868E9B6ABEC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'PK_MeetingProvider' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '85d45d68-ab3b-4b58-912d-2883b85800ac', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UQ_MeetingProvider_Code', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'UQ_MeetingProvider_Code');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0cf6f6db-fdfe-4c94-880b-27b183e54788', ei.[ID], 'D7DEB30F-25F0-4686-9D25-D0FFBFE997DF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'UQ_MeetingProvider_Code' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c028b730-ad98-422b-8e01-393e1d940b8a', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UQ_MeetingProvider_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'UQ_MeetingProvider_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '79271246-3b80-4012-a5dc-0d552d93ac70', ei.[ID], '7965A005-D597-47AF-9E50-8E601FBBB083', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'UQ_MeetingProvider_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '11fe72af-a231-4a50-af5d-a68f3c789000', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', 'PK_UserConnectedAccountToken', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND existing.[Name] = 'PK_UserConnectedAccountToken');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ee151385-1e28-4660-8266-64f60e7344a5', ei.[ID], '6F5BCC2F-AB74-4E17-8133-EB6E6037C948', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND ei.[Name] = 'PK_UserConnectedAccountToken' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '80f58c4c-aae4-4821-a055-13c923c3fd3e', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', 'UQ_UserConnectedAccountToken_Account', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND existing.[Name] = 'UQ_UserConnectedAccountToken_Account');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cf3fbe16-daa0-4f06-a486-0a7ea88ea897', ei.[ID], '6F209C63-43B3-4F1A-94A5-579AB343E4F2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND ei.[Name] = 'UQ_UserConnectedAccountToken_Account' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '07248915-484c-4980-b746-ae1edd8a49c8', 'B37E9516-3933-4B91-899B-9B192F025C71', 'IDX_UserConnectedAccount_UserID_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'IDX_UserConnectedAccount_UserID_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '035711fe-9107-4c5c-9571-6f2e78adc04b', ei.[ID], '27AA51BB-1C72-49D2-B989-A33D8494598D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'IDX_UserConnectedAccount_UserID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '01ea3e1f-dbd5-4523-b07b-8b9ce1aa4fb8', ei.[ID], 'B6655850-B145-4A70-85C8-18C3625AD507', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'IDX_UserConnectedAccount_UserID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cdff925f-64e5-462c-9da8-c5238b0f516a', 'B37E9516-3933-4B91-899B-9B192F025C71', 'PK_UserConnectedAccount', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'PK_UserConnectedAccount');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3b995cd2-59b1-4be5-a276-1ca6a715a71f', ei.[ID], '457E1569-FAB4-4FBB-8DC2-80F2827FBD6B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'PK_UserConnectedAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cb31e4f3-5025-41a7-83af-671eaf933d02', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_User_Provider', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'UQ_UserConnectedAccount_User_Provider');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1fe339a-88c8-4326-afe6-941c544befc7', ei.[ID], '27AA51BB-1C72-49D2-B989-A33D8494598D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_User_Provider' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f6aa42b5-0b48-4d4d-8bb9-2307cc530334', ei.[ID], '88122BFA-E38E-4DCD-B81F-81AE575DF480', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_User_Provider' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

/* SQL text to sync 4 entity field value row(s) for entity field ID 370AA19D-BB38-4DB7-81A1-6B7A590180E9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('711da649-d0e9-453b-90eb-160ea6ef9a6c', '370AA19D-BB38-4DB7-81A1-6B7A590180E9', 1, 'Google', 'Google', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('115c58f1-336f-4e96-8545-253d0aa8e21f', '370AA19D-BB38-4DB7-81A1-6B7A590180E9', 2, 'Microsoft 365', 'Microsoft 365', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d22ae268-d2f8-4cd9-a68d-47882166b33f', '370AA19D-BB38-4DB7-81A1-6B7A590180E9', 3, 'Slack', 'Slack', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6af78e9a-251a-43a0-a0aa-6b1ac3afa11c', '370AA19D-BB38-4DB7-81A1-6B7A590180E9', 4, 'Zoom', 'Zoom', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 370AA19D-BB38-4DB7-81A1-6B7A590180E9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='370AA19D-BB38-4DB7-81A1-6B7A590180E9';

/* SQL text to sync 4 entity field value row(s) for entity field ID 88122BFA-E38E-4DCD-B81F-81AE575DF480 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('60193c6f-9575-49c9-9a43-c18d9fe959f7', '88122BFA-E38E-4DCD-B81F-81AE575DF480', 1, 'Google', 'Google', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('40e37e45-738e-4dee-889f-a7932ff9c74e', '88122BFA-E38E-4DCD-B81F-81AE575DF480', 2, 'Microsoft 365', 'Microsoft 365', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6ed213cb-ee07-429d-a67a-f813a2dd220a', '88122BFA-E38E-4DCD-B81F-81AE575DF480', 3, 'Slack', 'Slack', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1d4d5a6e-2e0e-44a6-826f-38f46849e9d2', '88122BFA-E38E-4DCD-B81F-81AE575DF480', 4, 'Zoom', 'Zoom', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 88122BFA-E38E-4DCD-B81F-81AE575DF480 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='88122BFA-E38E-4DCD-B81F-81AE575DF480';

/* SQL text to sync 5 entity field value row(s) for entity field ID B6655850-B145-4A70-85C8-18C3625AD507 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('51a2be2e-391f-4cc8-abfe-425722513108', 'B6655850-B145-4A70-85C8-18C3625AD507', 1, 'Connected', 'Connected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aace523f-eafd-4dc7-a389-b5411e4a1c90', 'B6655850-B145-4A70-85C8-18C3625AD507', 2, 'Disconnected', 'Disconnected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bed544df-a9da-48bc-ab41-c421a99691e5', 'B6655850-B145-4A70-85C8-18C3625AD507', 3, 'Error', 'Error', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9cf248b7-d4c4-414e-ab5a-39e50c85365f', 'B6655850-B145-4A70-85C8-18C3625AD507', 4, 'Expired', 'Expired', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('73437cd5-1a9f-4954-a5e2-6ef0ebfcda35', 'B6655850-B145-4A70-85C8-18C3625AD507', 5, 'Revoked', 'Revoked', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID B6655850-B145-4A70-85C8-18C3625AD507 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='B6655850-B145-4A70-85C8-18C3625AD507';

/* Deterministic search-flag hygiene — seed name fields */

         UPDATE [${flyway:defaultSchema}].[EntityField]
         SET [IncludeInUserSearchAPI] = 1,
             [UserSearchPredicateAPI] = 'BeginsWith'
         WHERE [ID] IN (
            SELECT ranked.[ID] FROM (
               SELECT f.[ID],
                      ROW_NUMBER() OVER (
                         PARTITION BY f.[EntityID]
                         ORDER BY f.[Sequence], f.[Name]
                      ) AS rn
               FROM [${flyway:defaultSchema}].[EntityField] f
               INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = f.[EntityID]
               WHERE LOWER(f.[Name]) IN ('name','title','firstname','lastname','middlename','displayname','fullname','label')
                 AND f.[AutoUpdateIncludeInUserSearchAPI] = 1
                 AND f.[IncludeInUserSearchAPI] = 0
                 AND ISNULL(f.[IsPrimaryKey], 0) = 0
                 AND ISNULL(f.[IsVirtual], 0) = 0
                 AND LOWER(f.[Type]) IN ('nvarchar','varchar','char','nchar')
                 AND ISNULL(f.[Length], 0) <> -1
                 AND e.[VirtualEntity] = 0
                 AND e.[AllowUserSearchAPI] = 1
                 AND ISNULL(e.[FullTextSearchEnabled], 0) = 0
                 AND NOT ((e.[Name] = 'Logs' OR e.[Name] LIKE '% Logs') OR (e.[Name] = 'Log' OR e.[Name] LIKE '% Log') OR (e.[Name] = 'Runs' OR e.[Name] LIKE '% Runs') OR (e.[Name] = 'Run' OR e.[Name] LIKE '% Run') OR (e.[Name] = 'Run History' OR e.[Name] LIKE '% Run History') OR (e.[Name] = 'Run Steps' OR e.[Name] LIKE '% Run Steps') OR (e.[Name] = 'Run Messages' OR e.[Name] LIKE '% Run Messages') OR (e.[Name] = 'Execution Logs' OR e.[Name] LIKE '% Execution Logs') OR (e.[Name] = 'Details' OR e.[Name] LIKE '% Details') OR (e.[Name] = 'Detail' OR e.[Name] LIKE '% Detail') OR (e.[Name] = 'Lines' OR e.[Name] LIKE '% Lines') OR (e.[Name] = 'Line' OR e.[Name] LIKE '% Line') OR (e.[Name] = 'Items' OR e.[Name] LIKE '% Items') OR (e.[Name] = 'Item' OR e.[Name] LIKE '% Item') OR (e.[Name] = 'Steps' OR e.[Name] LIKE '% Steps') OR (e.[Name] = 'Step' OR e.[Name] LIKE '% Step') OR (e.[Name] = 'Params' OR e.[Name] LIKE '% Params') OR (e.[Name] = 'Param' OR e.[Name] LIKE '% Param') OR (e.[Name] = 'Mappings' OR e.[Name] LIKE '% Mappings') OR (e.[Name] = 'Mapping' OR e.[Name] LIKE '% Mapping') OR (e.[Name] = 'Audit' OR e.[Name] LIKE 'Audit %' OR e.[Name] LIKE '% Audit' OR e.[Name] LIKE '% Audit %') OR (e.[Name] = 'Record Change' OR e.[Name] LIKE 'Record Change %' OR e.[Name] LIKE '% Record Change' OR e.[Name] LIKE '% Record Change %'))
                 AND e.[SchemaName] NOT IN ('sys','staging')
                 AND NOT EXISTS (
               SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] f2
               WHERE f2.[EntityID] = e.[ID]
                 AND f2.[IncludeInUserSearchAPI] = 1
            )
            ) ranked
            WHERE ranked.rn <= 3
         );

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


/* Create Entity Relationship: MJ: Credential Types -> MJ: Meeting Providers (One To Many via UserCredentialTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ff75e583-7cfb-4da7-9394-adcc45a76e95' OR ([EntityID] = 'D512FF2E-A140-45A2-979A-20657AB77137' AND [RelatedEntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND [RelatedEntityJoinField] = 'UserCredentialTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ff75e583-7cfb-4da7-9394-adcc45a76e95', 'D512FF2E-A140-45A2-979A-20657AB77137', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UserCredentialTypeID', 'One To Many', 1, 1, 6, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Credential Types -> MJ: Meeting Providers (One To Many via OrgCredentialTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd1cf49c2-1132-4483-975d-5529feb93f91' OR ([EntityID] = 'D512FF2E-A140-45A2-979A-20657AB77137' AND [RelatedEntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND [RelatedEntityJoinField] = 'OrgCredentialTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d1cf49c2-1132-4483-975d-5529feb93f91', 'D512FF2E-A140-45A2-979A-20657AB77137', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'OrgCredentialTypeID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Meeting Providers -> MJ: Transcripts (One To Many via MeetingProviderID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a45e26d9-afc3-4c2a-93b9-58945fce6371' OR ([EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND [RelatedEntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND [RelatedEntityJoinField] = 'MeetingProviderID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a45e26d9-afc3-4c2a-93b9-58945fce6371', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', '639299CB-831A-4673-8F6E-7366F6986ACD', 'MeetingProviderID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: User Connected Accounts (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2a31e811-de0c-4b23-b285-a550f80bb359' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2a31e811-de0c-4b23-b285-a550f80bb359', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UserID', 'One To Many', 1, 1, 159, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Credentials -> MJ: Meeting Providers (One To Many via OrgCredentialID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ed0c2c03-c13e-4532-a7b5-a5e9763803f4' OR ([EntityID] = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND [RelatedEntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND [RelatedEntityJoinField] = 'OrgCredentialID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ed0c2c03-c13e-4532-a7b5-a5e9763803f4', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'OrgCredentialID', 'One To Many', 1, 1, 18, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: User Connected Account Tokens (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '10301de2-b2db-40b9-b6a3-bcb884dd0fa0' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('10301de2-b2db-40b9-b6a3-bcb884dd0fa0', 'B37E9516-3933-4B91-899B-9B192F025C71', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', 'UserConnectedAccountID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID F987B43F-6A72-480D-840A-90C5A11A0ED3 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F987B43F-6A72-480D-840A-90C5A11A0ED3', @RelatedEntityNameFieldMap='UserCredentialType';

/* SQL text to update entity field related entity name field map for entity field ID 5D4F302A-A977-4D82-A322-3E28C7DAF9CA */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='5D4F302A-A977-4D82-A322-3E28C7DAF9CA', @RelatedEntityNameFieldMap='OrgCredentialType';

/* SQL text to update entity field related entity name field map for entity field ID 364CA8C4-0792-4ADD-93D0-76C4F2F08D3E */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='364CA8C4-0792-4ADD-93D0-76C4F2F08D3E', @RelatedEntityNameFieldMap='OrgCredential';

/* Index for Foreign Keys for MeetingProvider */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserCredentialTypeID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserCredentialTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID ON [${flyway:defaultSchema}].[MeetingProvider] ([UserCredentialTypeID]);

-- Index for foreign key OrgCredentialTypeID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrgCredentialTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID ON [${flyway:defaultSchema}].[MeetingProvider] ([OrgCredentialTypeID]);

-- Index for foreign key OrgCredentialID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrgCredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID ON [${flyway:defaultSchema}].[MeetingProvider] ([OrgCredentialID]);

/* Base View SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: vwMeetingProviders
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Providers
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingProvider
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingProviders]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingProviders];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetingProviders]
AS
SELECT
    m.*,
    MJCredentialType_UserCredentialTypeID.[Name] AS [UserCredentialType],
    MJCredentialType_OrgCredentialTypeID.[Name] AS [OrgCredentialType],
    MJCredential_OrgCredentialID.[Name] AS [OrgCredential]
FROM
    [${flyway:defaultSchema}].[MeetingProvider] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[CredentialType] AS MJCredentialType_UserCredentialTypeID
  ON
    [m].[UserCredentialTypeID] = MJCredentialType_UserCredentialTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[CredentialType] AS MJCredentialType_OrgCredentialTypeID
  ON
    [m].[OrgCredentialTypeID] = MJCredentialType_OrgCredentialTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_OrgCredentialID
  ON
    [m].[OrgCredentialID] = MJCredential_OrgCredentialID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: Permissions for vwMeetingProviders
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spCreateMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider]
    @ID uniqueidentifier = NULL,
    @Code nvarchar(50),
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @UserCredentialTypeID_Clear bit = 0,
    @UserCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialTypeID_Clear bit = 0,
    @OrgCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialID_Clear bit = 0,
    @OrgCredentialID uniqueidentifier = NULL,
    @ConfigSchema_Clear bit = 0,
    @ConfigSchema nvarchar(MAX) = NULL,
    @DefaultConfiguration_Clear bit = 0,
    @DefaultConfiguration nvarchar(MAX) = NULL,
    @TranscriptDriverClass_Clear bit = 0,
    @TranscriptDriverClass nvarchar(255) = NULL,
    @SupportsTranscriptReadyNotification bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [ID],
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingProviders] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meeting Providers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spUpdateMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProvider]
    @ID uniqueidentifier,
    @Code nvarchar(50) = NULL,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @UserCredentialTypeID_Clear bit = 0,
    @UserCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialTypeID_Clear bit = 0,
    @OrgCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialID_Clear bit = 0,
    @OrgCredentialID uniqueidentifier = NULL,
    @ConfigSchema_Clear bit = 0,
    @ConfigSchema nvarchar(MAX) = NULL,
    @DefaultConfiguration_Clear bit = 0,
    @DefaultConfiguration nvarchar(MAX) = NULL,
    @TranscriptDriverClass_Clear bit = 0,
    @TranscriptDriverClass nvarchar(255) = NULL,
    @SupportsTranscriptReadyNotification bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingProvider]
    SET
        [Code] = ISNULL(@Code, [Code]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [IconClass] = CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, [IconClass]) END,
        [ConnectedAccountProvider] = CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, [ConnectedAccountProvider]) END,
        [UserCredentialTypeID] = CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, [UserCredentialTypeID]) END,
        [OrgCredentialTypeID] = CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, [OrgCredentialTypeID]) END,
        [OrgCredentialID] = CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, [OrgCredentialID]) END,
        [ConfigSchema] = CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, [ConfigSchema]) END,
        [DefaultConfiguration] = CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, [DefaultConfiguration]) END,
        [TranscriptDriverClass] = CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, [TranscriptDriverClass]) END,
        [SupportsTranscriptReadyNotification] = ISNULL(@SupportsTranscriptReadyNotification, [SupportsTranscriptReadyNotification]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingProviders] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingProviders]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProvider table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingProvider]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingProvider];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingProvider
ON [${flyway:defaultSchema}].[MeetingProvider]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingProvider]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingProvider] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meeting Providers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spDeleteMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProvider]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingProvider]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Providers */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID D231D3BE-8B5E-45CA-AA69-F600698520C8 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='D231D3BE-8B5E-45CA-AA69-F600698520C8', @RelatedEntityNameFieldMap='MeetingProvider';

/* SQL text to update entity field related entity name field map for entity field ID 27AA51BB-1C72-49D2-B989-A33D8494598D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='27AA51BB-1C72-49D2-B989-A33D8494598D', @RelatedEntityNameFieldMap='User';

/* Index for Foreign Keys for Transcript */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table Transcript
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Transcript_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_Transcript_OwnerUserID ON [${flyway:defaultSchema}].[Transcript] ([OwnerUserID]);

-- Index for foreign key HostEntityID in table Transcript
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Transcript_HostEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Transcript_HostEntityID ON [${flyway:defaultSchema}].[Transcript] ([HostEntityID]);

-- Index for foreign key HostRecordID in table Transcript
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Transcript_HostRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Transcript_HostRecordID ON [${flyway:defaultSchema}].[Transcript] ([HostRecordID]);

-- Index for foreign key ActiveTranscriptionRunID in table Transcript
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Transcript_ActiveTranscriptionRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActiveTranscriptionRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Transcript_ActiveTranscriptionRunID ON [${flyway:defaultSchema}].[Transcript] ([ActiveTranscriptionRunID]);

-- Index for foreign key MeetingProviderID in table Transcript
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Transcript]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MeetingProviderID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID ON [${flyway:defaultSchema}].[Transcript] ([MeetingProviderID]);

/* Base View SQL for MJ: Transcripts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: vwTranscripts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Transcripts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Transcript
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTranscripts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTranscripts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTranscripts]
AS
SELECT
    t.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJEntity_HostEntityID.[Name] AS [HostEntity],
    MJMeetingProvider_MeetingProviderID.[Name] AS [MeetingProvider]
FROM
    [${flyway:defaultSchema}].[Transcript] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [t].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_HostEntityID
  ON
    [t].[HostEntityID] = MJEntity_HostEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[MeetingProvider] AS MJMeetingProvider_MeetingProviderID
  ON
    [t].[MeetingProviderID] = MJMeetingProvider_MeetingProviderID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscripts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Transcripts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: Permissions for vwTranscripts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscripts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Transcripts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: spCreateTranscript
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Transcript
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTranscript]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTranscript];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTranscript]
    @ID uniqueidentifier = NULL,
    @Title_Clear bit = 0,
    @Title nvarchar(255) = NULL,
    @SourceKind nvarchar(40) = NULL,
    @OwnerUserID uniqueidentifier,
    @VisibilityScope nvarchar(30) = NULL,
    @HostEntityID_Clear bit = 0,
    @HostEntityID uniqueidentifier = NULL,
    @HostRecordID_Clear bit = 0,
    @HostRecordID nvarchar(450) = NULL,
    @LanguageCode_Clear bit = 0,
    @LanguageCode nvarchar(20) = NULL,
    @DurationMs_Clear bit = 0,
    @DurationMs int = NULL,
    @SegmentCount int = NULL,
    @WordCount int = NULL,
    @Status nvarchar(30) = NULL,
    @ActiveTranscriptionRunID_Clear bit = 0,
    @ActiveTranscriptionRunID uniqueidentifier = NULL,
    @MetadataJSON_Clear bit = 0,
    @MetadataJSON nvarchar(MAX) = NULL,
    @MeetingProviderID_Clear bit = 0,
    @MeetingProviderID uniqueidentifier = NULL,
    @ExternalTranscriptKey_Clear bit = 0,
    @ExternalTranscriptKey nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Transcript]
            (
                [ID],
                [Title],
                [SourceKind],
                [OwnerUserID],
                [VisibilityScope],
                [HostEntityID],
                [HostRecordID],
                [LanguageCode],
                [DurationMs],
                [SegmentCount],
                [WordCount],
                [Status],
                [ActiveTranscriptionRunID],
                [MetadataJSON],
                [MeetingProviderID],
                [ExternalTranscriptKey]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, NULL) END,
                ISNULL(@SourceKind, 'Notetaker'),
                @OwnerUserID,
                ISNULL(@VisibilityScope, 'Private'),
                CASE WHEN @HostEntityID_Clear = 1 THEN NULL ELSE ISNULL(@HostEntityID, NULL) END,
                CASE WHEN @HostRecordID_Clear = 1 THEN NULL ELSE ISNULL(@HostRecordID, NULL) END,
                CASE WHEN @LanguageCode_Clear = 1 THEN NULL ELSE ISNULL(@LanguageCode, NULL) END,
                CASE WHEN @DurationMs_Clear = 1 THEN NULL ELSE ISNULL(@DurationMs, NULL) END,
                ISNULL(@SegmentCount, 0),
                ISNULL(@WordCount, 0),
                ISNULL(@Status, 'Pending'),
                CASE WHEN @ActiveTranscriptionRunID_Clear = 1 THEN NULL ELSE ISNULL(@ActiveTranscriptionRunID, NULL) END,
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END,
                CASE WHEN @MeetingProviderID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingProviderID, NULL) END,
                CASE WHEN @ExternalTranscriptKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalTranscriptKey, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Transcript]
            (
                [Title],
                [SourceKind],
                [OwnerUserID],
                [VisibilityScope],
                [HostEntityID],
                [HostRecordID],
                [LanguageCode],
                [DurationMs],
                [SegmentCount],
                [WordCount],
                [Status],
                [ActiveTranscriptionRunID],
                [MetadataJSON],
                [MeetingProviderID],
                [ExternalTranscriptKey]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, NULL) END,
                ISNULL(@SourceKind, 'Notetaker'),
                @OwnerUserID,
                ISNULL(@VisibilityScope, 'Private'),
                CASE WHEN @HostEntityID_Clear = 1 THEN NULL ELSE ISNULL(@HostEntityID, NULL) END,
                CASE WHEN @HostRecordID_Clear = 1 THEN NULL ELSE ISNULL(@HostRecordID, NULL) END,
                CASE WHEN @LanguageCode_Clear = 1 THEN NULL ELSE ISNULL(@LanguageCode, NULL) END,
                CASE WHEN @DurationMs_Clear = 1 THEN NULL ELSE ISNULL(@DurationMs, NULL) END,
                ISNULL(@SegmentCount, 0),
                ISNULL(@WordCount, 0),
                ISNULL(@Status, 'Pending'),
                CASE WHEN @ActiveTranscriptionRunID_Clear = 1 THEN NULL ELSE ISNULL(@ActiveTranscriptionRunID, NULL) END,
                CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, NULL) END,
                CASE WHEN @MeetingProviderID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingProviderID, NULL) END,
                CASE WHEN @ExternalTranscriptKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalTranscriptKey, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwTranscripts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] TO [cdp_UI];

/* spCreate Permissions for MJ: Transcripts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] TO [cdp_UI];

/* spUpdate SQL for MJ: Transcripts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: spUpdateTranscript
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Transcript
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTranscript]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTranscript];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTranscript]
    @ID uniqueidentifier,
    @Title_Clear bit = 0,
    @Title nvarchar(255) = NULL,
    @SourceKind nvarchar(40) = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @VisibilityScope nvarchar(30) = NULL,
    @HostEntityID_Clear bit = 0,
    @HostEntityID uniqueidentifier = NULL,
    @HostRecordID_Clear bit = 0,
    @HostRecordID nvarchar(450) = NULL,
    @LanguageCode_Clear bit = 0,
    @LanguageCode nvarchar(20) = NULL,
    @DurationMs_Clear bit = 0,
    @DurationMs int = NULL,
    @SegmentCount int = NULL,
    @WordCount int = NULL,
    @Status nvarchar(30) = NULL,
    @ActiveTranscriptionRunID_Clear bit = 0,
    @ActiveTranscriptionRunID uniqueidentifier = NULL,
    @MetadataJSON_Clear bit = 0,
    @MetadataJSON nvarchar(MAX) = NULL,
    @MeetingProviderID_Clear bit = 0,
    @MeetingProviderID uniqueidentifier = NULL,
    @ExternalTranscriptKey_Clear bit = 0,
    @ExternalTranscriptKey nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Transcript]
    SET
        [Title] = CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, [Title]) END,
        [SourceKind] = ISNULL(@SourceKind, [SourceKind]),
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [VisibilityScope] = ISNULL(@VisibilityScope, [VisibilityScope]),
        [HostEntityID] = CASE WHEN @HostEntityID_Clear = 1 THEN NULL ELSE ISNULL(@HostEntityID, [HostEntityID]) END,
        [HostRecordID] = CASE WHEN @HostRecordID_Clear = 1 THEN NULL ELSE ISNULL(@HostRecordID, [HostRecordID]) END,
        [LanguageCode] = CASE WHEN @LanguageCode_Clear = 1 THEN NULL ELSE ISNULL(@LanguageCode, [LanguageCode]) END,
        [DurationMs] = CASE WHEN @DurationMs_Clear = 1 THEN NULL ELSE ISNULL(@DurationMs, [DurationMs]) END,
        [SegmentCount] = ISNULL(@SegmentCount, [SegmentCount]),
        [WordCount] = ISNULL(@WordCount, [WordCount]),
        [Status] = ISNULL(@Status, [Status]),
        [ActiveTranscriptionRunID] = CASE WHEN @ActiveTranscriptionRunID_Clear = 1 THEN NULL ELSE ISNULL(@ActiveTranscriptionRunID, [ActiveTranscriptionRunID]) END,
        [MetadataJSON] = CASE WHEN @MetadataJSON_Clear = 1 THEN NULL ELSE ISNULL(@MetadataJSON, [MetadataJSON]) END,
        [MeetingProviderID] = CASE WHEN @MeetingProviderID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingProviderID, [MeetingProviderID]) END,
        [ExternalTranscriptKey] = CASE WHEN @ExternalTranscriptKey_Clear = 1 THEN NULL ELSE ISNULL(@ExternalTranscriptKey, [ExternalTranscriptKey]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTranscripts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTranscripts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Transcript table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTranscript]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTranscript];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTranscript
ON [${flyway:defaultSchema}].[Transcript]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Transcript]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Transcript] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Transcripts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] TO [cdp_UI];

/* spDelete SQL for MJ: Transcripts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Transcripts
-- Item: spDeleteTranscript
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Transcript
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTranscript]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTranscript];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTranscript]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Transcript]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] TO [cdp_UI];

/* spDelete Permissions for MJ: Transcripts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] TO [cdp_UI];

/* Index for Foreign Keys for UserConnectedAccountToken */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserConnectedAccountID in table UserConnectedAccountToken
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountToken_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountToken]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountToken]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountToken_UserConnectedAccountID ON [${flyway:defaultSchema}].[UserConnectedAccountToken] ([UserConnectedAccountID]);

/* Base View SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: vwUserConnectedAccountTokens
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Tokens
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccountToken
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccountTokens]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTokens];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTokens]
AS
SELECT
    u.*
FROM
    [${flyway:defaultSchema}].[UserConnectedAccountToken] AS u
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: Permissions for vwUserConnectedAccountTokens
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spCreateUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken]
    @ID uniqueidentifier = NULL,
    @UserConnectedAccountID uniqueidentifier,
    @EncryptedTokenJSON nvarchar(MAX),
    @TokenType nvarchar(50) = NULL,
    @RefreshCount int = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountToken]
            (
                [ID],
                [UserConnectedAccountID],
                [EncryptedTokenJSON],
                [TokenType],
                [RefreshCount],
                [LastRefreshedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserConnectedAccountID,
                @EncryptedTokenJSON,
                ISNULL(@TokenType, 'Bearer'),
                ISNULL(@RefreshCount, 0),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountToken]
            (
                [UserConnectedAccountID],
                [EncryptedTokenJSON],
                [TokenType],
                [RefreshCount],
                [LastRefreshedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserConnectedAccountID,
                @EncryptedTokenJSON,
                ISNULL(@TokenType, 'Bearer'),
                ISNULL(@RefreshCount, 0),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Account Tokens */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spUpdateUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken]
    @ID uniqueidentifier,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @EncryptedTokenJSON nvarchar(MAX) = NULL,
    @TokenType nvarchar(50) = NULL,
    @RefreshCount int = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccountToken]
    SET
        [UserConnectedAccountID] = ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]),
        [EncryptedTokenJSON] = ISNULL(@EncryptedTokenJSON, [EncryptedTokenJSON]),
        [TokenType] = ISNULL(@TokenType, [TokenType]),
        [RefreshCount] = ISNULL(@RefreshCount, [RefreshCount]),
        [LastRefreshedAt] = CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, [LastRefreshedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccountTokens]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountToken table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccountToken]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccountToken];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccountToken
ON [${flyway:defaultSchema}].[UserConnectedAccountToken]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccountToken]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccountToken] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Account Tokens */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spDeleteUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccountToken]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Account Tokens */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserConnectedAccount */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserConnectedAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccount]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccount_UserID ON [${flyway:defaultSchema}].[UserConnectedAccount] ([UserID]);

/* Base View SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: vwUserConnectedAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccounts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccounts]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User]
FROM
    [${flyway:defaultSchema}].[UserConnectedAccount] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: Permissions for vwUserConnectedAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spCreateUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccount]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @Provider nvarchar(50),
    @ExternalAccountID_Clear bit = 0,
    @ExternalAccountID nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(320) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @TenantID_Clear bit = 0,
    @TenantID nvarchar(255) = NULL,
    @GrantedScopes_Clear bit = 0,
    @GrantedScopes nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @ConnectedAt datetimeoffset = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL,
    @ExpiresAt_Clear bit = 0,
    @ExpiresAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @DisconnectedAt_Clear bit = 0,
    @DisconnectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccount]
            (
                [ID],
                [UserID],
                [Provider],
                [ExternalAccountID],
                [ExternalEmail],
                [DisplayName],
                [TenantID],
                [GrantedScopes],
                [Status],
                [ConnectedAt],
                [LastRefreshedAt],
                [ExpiresAt],
                [LastError],
                [DisconnectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @Provider,
                CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, NULL) END,
                CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, NULL) END,
                ISNULL(@Status, 'Connected'),
                ISNULL(@ConnectedAt, sysdatetimeoffset()),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END,
                CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccount]
            (
                [UserID],
                [Provider],
                [ExternalAccountID],
                [ExternalEmail],
                [DisplayName],
                [TenantID],
                [GrantedScopes],
                [Status],
                [ConnectedAt],
                [LastRefreshedAt],
                [ExpiresAt],
                [LastError],
                [DisconnectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @Provider,
                CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, NULL) END,
                CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, NULL) END,
                ISNULL(@Status, 'Connected'),
                ISNULL(@ConnectedAt, sysdatetimeoffset()),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END,
                CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccounts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spUpdateUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccount]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @Provider nvarchar(50) = NULL,
    @ExternalAccountID_Clear bit = 0,
    @ExternalAccountID nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(320) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @TenantID_Clear bit = 0,
    @TenantID nvarchar(255) = NULL,
    @GrantedScopes_Clear bit = 0,
    @GrantedScopes nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @ConnectedAt datetimeoffset = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL,
    @ExpiresAt_Clear bit = 0,
    @ExpiresAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @DisconnectedAt_Clear bit = 0,
    @DisconnectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccount]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [Provider] = ISNULL(@Provider, [Provider]),
        [ExternalAccountID] = CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, [ExternalAccountID]) END,
        [ExternalEmail] = CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, [ExternalEmail]) END,
        [DisplayName] = CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, [DisplayName]) END,
        [TenantID] = CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, [TenantID]) END,
        [GrantedScopes] = CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, [GrantedScopes]) END,
        [Status] = ISNULL(@Status, [Status]),
        [ConnectedAt] = ISNULL(@ConnectedAt, [ConnectedAt]),
        [LastRefreshedAt] = CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, [LastRefreshedAt]) END,
        [ExpiresAt] = CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, [ExpiresAt]) END,
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [DisconnectedAt] = CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, [DisconnectedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccounts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccounts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccount table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccount]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccount];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccount
ON [${flyway:defaultSchema}].[UserConnectedAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccount]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccount] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spDeleteUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccount]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccount]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 5 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c1829636-74ab-4465-8521-043e93e95479' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'UserCredentialType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c1829636-74ab-4465-8521-043e93e95479',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'UserCredentialType',
            'User Credential Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7799aa40-9145-4c58-9310-e94c0b3c9a93' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'OrgCredentialType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7799aa40-9145-4c58-9310-e94c0b3c9a93',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'OrgCredentialType',
            'Org Credential Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '18441940-a6b2-42e0-9118-97b970c79b33' OR (EntityID = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND Name = 'OrgCredential')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '18441940-a6b2-42e0-9118-97b970c79b33',
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', -- Entity: MJ: Meeting Providers
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'),
            'OrgCredential',
            'Org Credential',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0bc3447-17f5-4949-88a8-0155681d4e2f' OR (EntityID = '639299CB-831A-4673-8F6E-7366F6986ACD' AND Name = 'MeetingProvider')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a0bc3447-17f5-4949-88a8-0155681d4e2f',
            '639299CB-831A-4673-8F6E-7366F6986ACD', -- Entity: MJ: Transcripts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD'),
            'MeetingProvider',
            'Meeting Provider',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '55a3ede9-0dbb-41ca-b942-2efb67c4fc72' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'User')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '55a3ede9-0dbb-41ca-b942-2efb67c4fc72',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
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

/* SQL text to sync entity indexes (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0eca7234-74ae-46a2-912f-cad9a8b032c3', '639299CB-831A-4673-8F6E-7366F6986ACD', 'IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3705d910-1c99-40bf-b087-64bd6cd188f6', ei.[ID], 'D231D3BE-8B5E-45CA-AA69-F600698520C8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '639299CB-831A-4673-8F6E-7366F6986ACD' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '719b54d5-9fcd-4ef5-90a0-100ca7ab5184', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b4887ebf-47e4-4297-b78a-b84c03de37c0', ei.[ID], '364CA8C4-0792-4ADD-93D0-76C4F2F08D3E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f430a8d5-d147-48d3-b03b-66a22dbfc142', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '505f5219-070d-4471-bffc-ac10722790e6', ei.[ID], '5D4F302A-A977-4D82-A322-3E28C7DAF9CA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '269bd1af-6fbc-4a12-9c4e-b5f47a6ad34d', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bf3d684c-4cc8-443b-bb8c-8d62fe2d03d6', ei.[ID], 'F987B43F-6A72-480D-840A-90C5A11A0ED3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

-- CodeGen Pass 2 stabilization (virtual FK views, SPs, and EntityFields)
/* Index for Foreign Keys for MeetingProvider */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserCredentialTypeID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserCredentialTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID ON [${flyway:defaultSchema}].[MeetingProvider] ([UserCredentialTypeID]);

-- Index for foreign key OrgCredentialTypeID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrgCredentialTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID ON [${flyway:defaultSchema}].[MeetingProvider] ([OrgCredentialTypeID]);

-- Index for foreign key OrgCredentialID in table MeetingProvider
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProvider]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrgCredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID ON [${flyway:defaultSchema}].[MeetingProvider] ([OrgCredentialID]);

/* Base View SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: vwMeetingProviders
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Providers
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingProvider
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingProviders]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingProviders];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetingProviders]
AS
SELECT
    m.*,
    MJCredentialType_UserCredentialTypeID.[Name] AS [UserCredentialType],
    MJCredentialType_OrgCredentialTypeID.[Name] AS [OrgCredentialType],
    MJCredential_OrgCredentialID.[Name] AS [OrgCredential]
FROM
    [${flyway:defaultSchema}].[MeetingProvider] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[CredentialType] AS MJCredentialType_UserCredentialTypeID
  ON
    [m].[UserCredentialTypeID] = MJCredentialType_UserCredentialTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[CredentialType] AS MJCredentialType_OrgCredentialTypeID
  ON
    [m].[OrgCredentialTypeID] = MJCredentialType_OrgCredentialTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_OrgCredentialID
  ON
    [m].[OrgCredentialID] = MJCredential_OrgCredentialID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: Permissions for vwMeetingProviders
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spCreateMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider]
    @ID uniqueidentifier = NULL,
    @Code nvarchar(50),
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @UserCredentialTypeID_Clear bit = 0,
    @UserCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialTypeID_Clear bit = 0,
    @OrgCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialID_Clear bit = 0,
    @OrgCredentialID uniqueidentifier = NULL,
    @ConfigSchema_Clear bit = 0,
    @ConfigSchema nvarchar(MAX) = NULL,
    @DefaultConfiguration_Clear bit = 0,
    @DefaultConfiguration nvarchar(MAX) = NULL,
    @TranscriptDriverClass_Clear bit = 0,
    @TranscriptDriverClass nvarchar(255) = NULL,
    @SupportsTranscriptReadyNotification bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [ID],
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingProvider]
            (
                [Code],
                [Name],
                [Description],
                [IconClass],
                [ConnectedAccountProvider],
                [UserCredentialTypeID],
                [OrgCredentialTypeID],
                [OrgCredentialID],
                [ConfigSchema],
                [DefaultConfiguration],
                [TranscriptDriverClass],
                [SupportsTranscriptReadyNotification],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Code,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, NULL) END,
                CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, NULL) END,
                CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, NULL) END,
                CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, NULL) END,
                CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, NULL) END,
                CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, NULL) END,
                ISNULL(@SupportsTranscriptReadyNotification, 0),
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingProviders] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meeting Providers */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spUpdateMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProvider]
    @ID uniqueidentifier,
    @Code nvarchar(50) = NULL,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @ConnectedAccountProvider_Clear bit = 0,
    @ConnectedAccountProvider nvarchar(50) = NULL,
    @UserCredentialTypeID_Clear bit = 0,
    @UserCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialTypeID_Clear bit = 0,
    @OrgCredentialTypeID uniqueidentifier = NULL,
    @OrgCredentialID_Clear bit = 0,
    @OrgCredentialID uniqueidentifier = NULL,
    @ConfigSchema_Clear bit = 0,
    @ConfigSchema nvarchar(MAX) = NULL,
    @DefaultConfiguration_Clear bit = 0,
    @DefaultConfiguration nvarchar(MAX) = NULL,
    @TranscriptDriverClass_Clear bit = 0,
    @TranscriptDriverClass nvarchar(255) = NULL,
    @SupportsTranscriptReadyNotification bit = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingProvider]
    SET
        [Code] = ISNULL(@Code, [Code]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [IconClass] = CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, [IconClass]) END,
        [ConnectedAccountProvider] = CASE WHEN @ConnectedAccountProvider_Clear = 1 THEN NULL ELSE ISNULL(@ConnectedAccountProvider, [ConnectedAccountProvider]) END,
        [UserCredentialTypeID] = CASE WHEN @UserCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UserCredentialTypeID, [UserCredentialTypeID]) END,
        [OrgCredentialTypeID] = CASE WHEN @OrgCredentialTypeID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialTypeID, [OrgCredentialTypeID]) END,
        [OrgCredentialID] = CASE WHEN @OrgCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgCredentialID, [OrgCredentialID]) END,
        [ConfigSchema] = CASE WHEN @ConfigSchema_Clear = 1 THEN NULL ELSE ISNULL(@ConfigSchema, [ConfigSchema]) END,
        [DefaultConfiguration] = CASE WHEN @DefaultConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@DefaultConfiguration, [DefaultConfiguration]) END,
        [TranscriptDriverClass] = CASE WHEN @TranscriptDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptDriverClass, [TranscriptDriverClass]) END,
        [SupportsTranscriptReadyNotification] = ISNULL(@SupportsTranscriptReadyNotification, [SupportsTranscriptReadyNotification]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingProviders] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingProviders]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProvider table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingProvider]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingProvider];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingProvider
ON [${flyway:defaultSchema}].[MeetingProvider]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingProvider]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingProvider] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meeting Providers */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spDeleteMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProvider];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProvider]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingProvider]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Providers */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserConnectedAccountToken */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserConnectedAccountID in table UserConnectedAccountToken
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountToken_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountToken]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountToken]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountToken_UserConnectedAccountID ON [${flyway:defaultSchema}].[UserConnectedAccountToken] ([UserConnectedAccountID]);

/* Base View SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: vwUserConnectedAccountTokens
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Tokens
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccountToken
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccountTokens]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTokens];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTokens]
AS
SELECT
    u.*
FROM
    [${flyway:defaultSchema}].[UserConnectedAccountToken] AS u
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: Permissions for vwUserConnectedAccountTokens
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spCreateUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken]
    @ID uniqueidentifier = NULL,
    @UserConnectedAccountID uniqueidentifier,
    @EncryptedTokenJSON nvarchar(MAX),
    @TokenType nvarchar(50) = NULL,
    @RefreshCount int = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountToken]
            (
                [ID],
                [UserConnectedAccountID],
                [EncryptedTokenJSON],
                [TokenType],
                [RefreshCount],
                [LastRefreshedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserConnectedAccountID,
                @EncryptedTokenJSON,
                ISNULL(@TokenType, 'Bearer'),
                ISNULL(@RefreshCount, 0),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountToken]
            (
                [UserConnectedAccountID],
                [EncryptedTokenJSON],
                [TokenType],
                [RefreshCount],
                [LastRefreshedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserConnectedAccountID,
                @EncryptedTokenJSON,
                ISNULL(@TokenType, 'Bearer'),
                ISNULL(@RefreshCount, 0),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Account Tokens */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spUpdateUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken]
    @ID uniqueidentifier,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @EncryptedTokenJSON nvarchar(MAX) = NULL,
    @TokenType nvarchar(50) = NULL,
    @RefreshCount int = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccountToken]
    SET
        [UserConnectedAccountID] = ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]),
        [EncryptedTokenJSON] = ISNULL(@EncryptedTokenJSON, [EncryptedTokenJSON]),
        [TokenType] = ISNULL(@TokenType, [TokenType]),
        [RefreshCount] = ISNULL(@RefreshCount, [RefreshCount]),
        [LastRefreshedAt] = CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, [LastRefreshedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccountTokens]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountToken table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccountToken]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccountToken];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccountToken
ON [${flyway:defaultSchema}].[UserConnectedAccountToken]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccountToken]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccountToken] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Account Tokens */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Account Tokens */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Tokens
-- Item: spDeleteUserConnectedAccountToken
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccountToken
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccountToken]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Account Tokens */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserConnectedAccount */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserConnectedAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccount]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccount_UserID ON [${flyway:defaultSchema}].[UserConnectedAccount] ([UserID]);

/* Base View SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: vwUserConnectedAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccounts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccounts]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User]
FROM
    [${flyway:defaultSchema}].[UserConnectedAccount] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: Permissions for vwUserConnectedAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spCreateUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccount]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @Provider nvarchar(50),
    @ExternalAccountID_Clear bit = 0,
    @ExternalAccountID nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(320) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @TenantID_Clear bit = 0,
    @TenantID nvarchar(255) = NULL,
    @GrantedScopes_Clear bit = 0,
    @GrantedScopes nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @ConnectedAt datetimeoffset = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL,
    @ExpiresAt_Clear bit = 0,
    @ExpiresAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @DisconnectedAt_Clear bit = 0,
    @DisconnectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccount]
            (
                [ID],
                [UserID],
                [Provider],
                [ExternalAccountID],
                [ExternalEmail],
                [DisplayName],
                [TenantID],
                [GrantedScopes],
                [Status],
                [ConnectedAt],
                [LastRefreshedAt],
                [ExpiresAt],
                [LastError],
                [DisconnectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @Provider,
                CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, NULL) END,
                CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, NULL) END,
                ISNULL(@Status, 'Connected'),
                ISNULL(@ConnectedAt, sysdatetimeoffset()),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END,
                CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccount]
            (
                [UserID],
                [Provider],
                [ExternalAccountID],
                [ExternalEmail],
                [DisplayName],
                [TenantID],
                [GrantedScopes],
                [Status],
                [ConnectedAt],
                [LastRefreshedAt],
                [ExpiresAt],
                [LastError],
                [DisconnectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @Provider,
                CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, NULL) END,
                CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, NULL) END,
                ISNULL(@Status, 'Connected'),
                ISNULL(@ConnectedAt, sysdatetimeoffset()),
                CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, NULL) END,
                CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccounts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Accounts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spUpdateUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccount]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @Provider nvarchar(50) = NULL,
    @ExternalAccountID_Clear bit = 0,
    @ExternalAccountID nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(320) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @TenantID_Clear bit = 0,
    @TenantID nvarchar(255) = NULL,
    @GrantedScopes_Clear bit = 0,
    @GrantedScopes nvarchar(MAX) = NULL,
    @Status nvarchar(30) = NULL,
    @ConnectedAt datetimeoffset = NULL,
    @LastRefreshedAt_Clear bit = 0,
    @LastRefreshedAt datetimeoffset = NULL,
    @ExpiresAt_Clear bit = 0,
    @ExpiresAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @DisconnectedAt_Clear bit = 0,
    @DisconnectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccount]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [Provider] = ISNULL(@Provider, [Provider]),
        [ExternalAccountID] = CASE WHEN @ExternalAccountID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalAccountID, [ExternalAccountID]) END,
        [ExternalEmail] = CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, [ExternalEmail]) END,
        [DisplayName] = CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, [DisplayName]) END,
        [TenantID] = CASE WHEN @TenantID_Clear = 1 THEN NULL ELSE ISNULL(@TenantID, [TenantID]) END,
        [GrantedScopes] = CASE WHEN @GrantedScopes_Clear = 1 THEN NULL ELSE ISNULL(@GrantedScopes, [GrantedScopes]) END,
        [Status] = ISNULL(@Status, [Status]),
        [ConnectedAt] = ISNULL(@ConnectedAt, [ConnectedAt]),
        [LastRefreshedAt] = CASE WHEN @LastRefreshedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastRefreshedAt, [LastRefreshedAt]) END,
        [ExpiresAt] = CASE WHEN @ExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@ExpiresAt, [ExpiresAt]) END,
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [DisconnectedAt] = CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, [DisconnectedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccounts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccounts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccount table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccount]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccount];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccount
ON [${flyway:defaultSchema}].[UserConnectedAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccount]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccount] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Accounts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Accounts
-- Item: spDeleteUserConnectedAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccount]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccount]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Accounts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_Developer], [cdp_Integration];
GO

-- =============================================================================
-- Post-CodeGen Security Lockdown (Zero Non-System Token Vault Grants &
-- Immediate Pre-Sync Hardening for UserConnectedAccount / Token / MeetingProvider)
-- =============================================================================

-- 1. Revoke all non-System database privileges on UserConnectedAccountToken objects
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

-- 2. Revoke Developer/Integration database privileges on owner-only UserConnectedAccount objects
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];

-- 3. Lock down MJ: User Connected Account Tokens entity, field encryption, and parent relationship
UPDATE [${flyway:defaultSchema}].[Entity]
SET [IncludeInAPI] = 1,
    [AllowAllRowsAPI] = 0,
    [AllowCreateAPI] = 0,
    [AllowUpdateAPI] = 0,
    [AllowDeleteAPI] = 0,
    [AllowUserSearchAPI] = 0,
    [AllowCaching] = 0,
    [TrustServerCacheCompletely] = 0,
    [TrackRecordChanges] = 0
WHERE [ID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD';

UPDATE [${flyway:defaultSchema}].[EntityField]
SET [Encrypt] = 1,
    [EncryptionKeyID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[EncryptionKey] WHERE [Name] = N'Base Encryption Key'),
    [AllowDecryptInAPI] = 0,
    [SendEncryptedValue] = 0
WHERE [EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
  AND [Name] = N'EncryptedTokenJSON';

UPDATE [${flyway:defaultSchema}].[EntityRelationship]
SET [DisplayInForm] = 0,
    [BundleInAPI] = 0
WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND [RelatedEntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
  AND [RelatedEntityJoinField] = N'UserConnectedAccountID';

-- 4. Seed owner-only RLS filter for MJ: User Connected Accounts (matches metadata/row-level-security-filters/)
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031',
    N'UI: User Connected Accounts - Owner Rows',
    N'Restricts UserConnectedAccount rows strictly to the owning user.',
    N'[UserID] = ''{{UserID}}''',
    N'{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031' OR [Name] = N'UI: User Connected Accounts - Owner Rows'
);

-- 5. Lock down EntityPermission rows immediately (zero non-System grants on token vault, owner-only RLS on connected accounts)
UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
  AND r.[Name] IN (N'UI', N'Developer', N'Integration');

UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND r.[Name] IN (N'Developer', N'Integration');

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031',
    ep.[CreateRLSFilterID] = '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031',
    ep.[UpdateRLSFilterID] = '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031',
    ep.[DeleteRLSFilterID] = '91F4D2C8-3A67-4E51-B8D2-6E4C1A9F7031'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND r.[Name] = N'UI';

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
  AND r.[Name] IN (N'UI', N'Integration');

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
  AND r.[Name] = N'Developer';

-- Ensure System role has full CRUD on all three entities
INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '5A1D7E23-4B89-4F01-9C2E-6A7B8D109E01', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '6B2E8F34-5C9A-4E12-AD3F-7B8C9E21AF02', 'B37E9516-3933-4B91-899B-9B192F025C71', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '7C3F9045-6DAB-4D23-BE4A-8C9DAF32B003', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

