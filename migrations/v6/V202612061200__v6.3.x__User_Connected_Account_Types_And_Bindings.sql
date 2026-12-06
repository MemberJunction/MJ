-- =============================================================================
-- Metadata-Driven User Connected Account Types, Mandatory TypeID, and
-- Polymorphic User Connected Account Bindings
--
-- 1. UserConnectedAccountType (MJ: User Connected Account Types):
--    Metadata-driven registry of external account types (OAuth2 PKCE, OAuth2,
--    API Key, Personal Access Token) with Category, OAuthConfigJSON,
--    FieldSchemaJSON, OrgAppCredentialID, DriverClass, IsEnabledForOrg,
--    AllowMultiplePerUser, and Status.
--    Seeds the 4 built-in types (Microsoft 365, Google, Slack, Zoom) with
--    deterministic UUIDs matching metadata/user-connected-account-types/ so
--    existing UserConnectedAccount rows backfill cleanly on both fresh and
--    upgraded databases.
-- 2. UserConnectedAccount (MJ: User Connected Accounts):
--    Adds mandatory TypeID (FK -> UserConnectedAccountType) and optional Label,
--    backfills TypeID from Provider, updates the immutable-ownership trigger,
--    drops legacy Provider column/constraints, and adds filtered unique index
--    UQ_UserConnectedAccount_User_Type_Ext on (UserID, TypeID, ExternalAccountID).
-- 3. UserConnectedAccountBinding (MJ: User Connected Account Bindings):
--    Polymorphic binding table scoping a user's connected account to specific
--    AI Agents, Applications, or other MJ entities (TargetEntityID +
--    TargetRecordID), protected by owner-only Native DB RLS and an immutable
--    ownership trigger.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. UserConnectedAccountType (Metadata-Driven Connected Account Type Registry)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserConnectedAccountType_ID] DEFAULT NEWSEQUENTIALID(),
    [Name] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Code] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Category] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IconClass] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LogoURL] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AuthFlow] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserConnectedAccountType_AuthFlow] DEFAULT N'OAuth2 PKCE',
    [OAuthConfigJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [FieldSchemaJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [OrgAppCredentialID] UNIQUEIDENTIFIER NULL,
    [DriverClass] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsEnabledForOrg] BIT NOT NULL
        CONSTRAINT [DF_UserConnectedAccountType_IsEnabledForOrg] DEFAULT 0,
    [AllowMultiplePerUser] BIT NOT NULL
        CONSTRAINT [DF_UserConnectedAccountType_AllowMultiplePerUser] DEFAULT 0,
    [Status] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserConnectedAccountType_Status] DEFAULT N'Active',
    CONSTRAINT [PK_UserConnectedAccountType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_UserConnectedAccountType_Name] UNIQUE ([Name]),
    CONSTRAINT [UQ_UserConnectedAccountType_Code] UNIQUE ([Code]),
    CONSTRAINT [FK_UserConnectedAccountType_OrgAppCredential]
        FOREIGN KEY ([OrgAppCredentialID]) REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [CK_UserConnectedAccountType_Category]
        CHECK ([Category] IN (N'Productivity', N'Communication', N'Meetings', N'CRM', N'Developer Tools', N'Project Management', N'Other')),
    CONSTRAINT [CK_UserConnectedAccountType_AuthFlow]
        CHECK ([AuthFlow] IN (N'OAuth2 PKCE', N'OAuth2', N'API Key', N'Personal Access Token')),
    CONSTRAINT [CK_UserConnectedAccountType_Status]
        CHECK ([Status] IN (N'Active', N'Deprecated', N'Disabled'))
);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Metadata-driven registry of supported external connected account types (OAuth2 PKCE, OAuth2, API Key, Personal Access Token) governing org enablement, auth flow configuration, and multi-account support.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-readable display name of the connected account type (for example Microsoft 365, Google, Slack, Zoom).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Unique URL-safe code used in OAuth routes and lookups (for example microsoft365, google, slack, zoom).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'Code';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Logical grouping category shown in the Connected Accounts UI (Productivity, Communication, Meetings, CRM, Developer Tools, Project Management, or Other).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'Category';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Plain-English description of what connecting this account type enables for the user.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Font Awesome icon class displayed on connected account cards.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'IconClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional brand logo image URL for this connected account type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'LogoURL';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Authentication mechanism used when a user connects an account of this type (OAuth2 PKCE, OAuth2, API Key, or Personal Access Token).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'AuthFlow';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON configuration defining OAuth endpoints, default scopes, extra authorize parameters, token auth method, and profile field mappings.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'OAuthConfigJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON field schema describing user-supplied secret/identity form inputs for API Key and Personal Access Token account types.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'FieldSchemaJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional MJ: Credentials record supplying the organization-level OAuth client ID, client secret, and tenant ID for this account type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'OrgAppCredentialID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional ClassFactory driver key for custom connection verification or token refresh logic.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'DriverClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Administrator toggle controlling whether users in this organization may connect accounts of this type (defaults to 0 / disabled).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'IsEnabledForOrg';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether a single user may connect multiple distinct external accounts of this type simultaneously.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'AllowMultiplePerUser';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Lifecycle status of this connected account type (Active, Deprecated, or Disabled).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountType', @level2type=N'COLUMN', @level2name=N'Status';
GO

-- Seed the 4 built-in types with deterministic UUIDs matching
-- metadata/user-connected-account-types/.user-connected-account-types.json so
-- existing UserConnectedAccount rows can be backfilled deterministically.
INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountType]
    ([ID], [Name], [Code], [Category], [Description], [IconClass], [AuthFlow], [OAuthConfigJSON], [IsEnabledForOrg], [AllowMultiplePerUser], [Status])
VALUES
    (
        '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
        N'Microsoft 365',
        N'microsoft365',
        N'Productivity',
        N'Connect your Microsoft 365 work account for delegated Outlook email, calendar scheduling, and Microsoft Teams integration.',
        N'fa-brands fa-microsoft',
        N'OAuth2 PKCE',
        N'{"authorizeUrl":"https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize","tokenUrl":"https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token","userInfoUrl":"https://graph.microsoft.com/v1.0/me","defaultScopes":"openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite","scopeParam":"scope","extraAuthorizeParams":{"response_mode":"query","prompt":"select_account"},"tokenAuthMethod":"body","defaultTenantId":"common","envPrefix":"OAUTH_MICROSOFT365","credentialNames":["OAuth - Microsoft 365","ConnectedAccount:Microsoft 365","OAuth:microsoft365"],"profileMapping":{"externalAccountId":["id"],"externalEmail":["mail","userPrincipalName"],"displayName":["displayName"],"tenantId":[]},"availableScopes":[{"scope":"User.Read","label":"Profile","description":"Read your basic Microsoft 365 profile"},{"scope":"Mail.ReadWrite","label":"Mail (Read & Draft)","description":"Read Outlook messages and create drafts"},{"scope":"Calendars.ReadWrite","label":"Calendar","description":"Read and schedule Outlook calendar events"},{"scope":"OnlineMeetings.ReadWrite","label":"Teams Meetings","description":"Create and manage Microsoft Teams online meetings"},{"scope":"OnlineMeetingTranscript.Read.All","label":"Meeting Transcripts","description":"Retrieve transcripts from your Microsoft Teams meetings"},{"scope":"ChannelMessage.Read.All","label":"Teams Channels","description":"Observe messages in followed Microsoft Teams channels"}]}',
        0,
        0,
        N'Active'
    ),
    (
        '152F51CD-B915-4F9A-8294-38B677A2BCBD',
        N'Google',
        N'google',
        N'Productivity',
        N'Connect your Google Workspace or Gmail account for delegated Gmail reading, draft composition, and Google Calendar access.',
        N'fa-brands fa-google',
        N'OAuth2 PKCE',
        N'{"authorizeUrl":"https://accounts.google.com/o/oauth2/v2/auth","tokenUrl":"https://oauth2.googleapis.com/token","userInfoUrl":"https://www.googleapis.com/oauth2/v2/userinfo","defaultScopes":"openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar","scopeParam":"scope","extraAuthorizeParams":{"access_type":"offline","prompt":"consent"},"tokenAuthMethod":"body","envPrefix":"OAUTH_GOOGLE","credentialNames":["OAuth - Google","ConnectedAccount:Google","OAuth:google"],"profileMapping":{"externalAccountId":["id","sub"],"externalEmail":["email"],"displayName":["name"],"tenantId":["hd"]},"availableScopes":[{"scope":"https://www.googleapis.com/auth/gmail.readonly","label":"Gmail (Read Only)","description":"Read Gmail messages and threads"},{"scope":"https://www.googleapis.com/auth/gmail.compose","label":"Gmail (Compose Drafts)","description":"Create Gmail drafts without sending"},{"scope":"https://www.googleapis.com/auth/calendar","label":"Google Calendar","description":"View and manage Google Calendar events and Google Meet links"},{"scope":"https://www.googleapis.com/auth/meetings.space.readonly","label":"Google Meet Transcripts","description":"Retrieve Google Meet recordings and transcripts"}]}',
        0,
        0,
        N'Active'
    ),
    (
        '5BD74A9F-AE6B-4B41-91C6-CEB34763F983',
        N'Slack',
        N'slack',
        N'Communication',
        N'Connect your Slack workspace account so authorized agents can observe selected channels and coordinate messages on your behalf.',
        N'fa-brands fa-slack',
        N'OAuth2 PKCE',
        N'{"authorizeUrl":"https://slack.com/oauth/v2/authorize","tokenUrl":"https://slack.com/api/oauth.v2.access","userInfoUrl":"https://slack.com/api/auth.test","defaultScopes":"channels:read,channels:history,users:read","scopeParam":"user_scope","tokenAuthMethod":"body","tokenResponseRoot":"authed_user","envPrefix":"OAUTH_SLACK","credentialNames":["OAuth - Slack","ConnectedAccount:Slack","OAuth:slack"],"profileMapping":{"externalAccountId":["user_id","authed_user.id"],"externalEmail":[],"displayName":["user","team.name"],"tenantId":["team_id","team.id"]},"availableScopes":[{"scope":"channels:read","label":"List Channels","description":"View public channel metadata"},{"scope":"channels:history","label":"Channel History","description":"Read recent messages in followed channels"},{"scope":"users:read","label":"Workspace Directory","description":"Resolve Slack member names"}]}',
        0,
        0,
        N'Active'
    ),
    (
        '9AEDAB74-7EAD-4151-9057-54B126A7CE7D',
        N'Zoom',
        N'zoom',
        N'Meetings',
        N'Connect your Zoom account to retrieve meeting recordings, transcripts, and schedule meetings directly as yourself.',
        N'fa-solid fa-video',
        N'OAuth2 PKCE',
        N'{"authorizeUrl":"https://zoom.us/oauth/authorize","tokenUrl":"https://zoom.us/oauth/token","userInfoUrl":"https://api.zoom.us/v2/users/me","defaultScopes":"meeting:read meeting:write cloud_recording:read user:read","scopeParam":"scope","tokenAuthMethod":"basic","envPrefix":"OAUTH_ZOOM","credentialNames":["OAuth - Zoom","ConnectedAccount:Zoom","OAuth:zoom"],"profileMapping":{"externalAccountId":["id"],"externalEmail":["email"],"displayName":["first_name+last_name","display_name"],"tenantId":["account_id"]},"availableScopes":[{"scope":"user:read","label":"Profile","description":"Read your Zoom user profile"},{"scope":"meeting:read","label":"Meetings (Read)","description":"View meetings and transcripts"},{"scope":"meeting:write","label":"Meetings (Write)","description":"Create and update Zoom meetings"},{"scope":"cloud_recording:read","label":"Recordings & Transcripts","description":"Retrieve Zoom cloud recordings and meeting transcripts"}]}',
        0,
        0,
        N'Active'
    );
GO

-- -----------------------------------------------------------------------------
-- 2. UserConnectedAccount: Add Mandatory TypeID & Label, Backfill, Drop Provider
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    ADD [TypeID] UNIQUEIDENTIFIER NULL,
        [Label] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

UPDATE a
SET a.[TypeID] = t.[ID]
FROM [${flyway:defaultSchema}].[UserConnectedAccount] AS a
INNER JOIN [${flyway:defaultSchema}].[UserConnectedAccountType] AS t
    ON t.[Name] = a.[Provider];
GO

ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    ALTER COLUMN [TypeID] UNIQUEIDENTIFIER NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    ADD CONSTRAINT [FK_UserConnectedAccount_Type]
        FOREIGN KEY ([TypeID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccountType]([ID]);
GO

-- Update immutable-ownership trigger to guard UserID and TypeID before dropping Provider
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccount_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([UserID]) OR UPDATE([TypeID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    DROP CONSTRAINT [UQ_UserConnectedAccount_User_Provider],
                    [CK_UserConnectedAccount_Provider];
GO

ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    DROP COLUMN [Provider];
GO

SET QUOTED_IDENTIFIER ON;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccount]
    ADD CONSTRAINT [UQ_UserConnectedAccount_ID_UserID] UNIQUE ([ID], [UserID]);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_UserConnectedAccount_User_Type_Ext]
    ON [${flyway:defaultSchema}].[UserConnectedAccount] ([UserID], [TypeID], [ExternalAccountID])
    WHERE [ExternalAccountID] IS NOT NULL;
GO

EXEC sp_updateextendedproperty @name=N'MS_Description', @value=N'Per-user connected external account metadata typed via UserConnectedAccountType. Protected by owner-only Native DB RLS; secret OAuth tokens and API keys live strictly in UserConnectedAccountToken with zero API read grants.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Connected account type defining the external service and authentication flow for this connection.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'TypeID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional user-friendly label distinguishing multiple connected accounts of the same type (for example Work Gmail vs Personal Gmail).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccount', @level2type=N'COLUMN', @level2name=N'Label';
GO

-- -----------------------------------------------------------------------------
-- 3. UserConnectedAccountBinding (Polymorphic Agent / App Account Bindings)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserConnectedAccountBinding_ID] DEFAULT NEWSEQUENTIALID(),
    [UserConnectedAccountID] UNIQUEIDENTIFIER NOT NULL,
    [UserID] UNIQUEIDENTIFIER NOT NULL,
    [TargetEntityID] UNIQUEIDENTIFIER NOT NULL,
    [TargetRecordID] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [IsEnabled] BIT NOT NULL
        CONSTRAINT [DF_UserConnectedAccountBinding_IsEnabled] DEFAULT 1,
    [AllowedScopesJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_UserConnectedAccountBinding] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_UserConnectedAccountBinding_Account_Target]
        UNIQUE ([UserConnectedAccountID], [TargetEntityID], [TargetRecordID]),
    CONSTRAINT [FK_UserConnectedAccountBinding_Account]
        FOREIGN KEY ([UserConnectedAccountID], [UserID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID], [UserID]) ON DELETE CASCADE,
    CONSTRAINT [FK_UserConnectedAccountBinding_User]
        FOREIGN KEY ([UserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_UserConnectedAccountBinding_TargetEntity]
        FOREIGN KEY ([TargetEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID])
);
GO

CREATE NONCLUSTERED INDEX [IDX_UserConnectedAccountBinding_User_Target]
    ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] ([UserID], [TargetEntityID], [TargetRecordID]);
GO

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Polymorphic per-user bindings granting specific AI Agents, Applications, or other MJ records scoped access to a user''s connected account. Protected by owner-only Native DB RLS.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Connected account being bound (ON DELETE CASCADE when the connected account is deleted).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'UserConnectedAccountID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Denormalized owner UserID matching the parent UserConnectedAccount for owner-only Native DB RLS.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'UserID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Polymorphic target entity ID (for example MJ: AI Agents or MJ: Applications) that this binding applies to.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'TargetEntityID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Primary key of the target record in TargetEntityID granted access to the connected account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'TargetRecordID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this binding is currently active and permits the target record to use the connected account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'IsEnabled';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional JSON array of scope strings narrowing the granted scopes that the target record may exercise on this connected account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'UserConnectedAccountBinding', @level2type=N'COLUMN', @level2name=N'AllowedScopesJSON';
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccountBinding_ImmutableOwnership]
ON [${flyway:defaultSchema}].[UserConnectedAccountBinding]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([UserID]) OR UPDATE([UserConnectedAccountID]) OR UPDATE([TargetEntityID]) OR UPDATE([TargetRecordID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
--
-- Contains CodeGen output for:
--   - MJ: User Connected Account Types (Entity, EntityFields, EntityFieldValues,
--     EntityIndexes, EntityRelationships, BaseView, CRUD sprocs, permissions)
--   - MJ: User Connected Accounts (updated TypeID/Label/Type fields, BaseView,
--     CRUD sprocs, FK indexes, EntityRelationships, dropped Provider cleanup)
--   - MJ: User Connected Account Bindings (Entity, EntityFields, EntityIndexes,
--     EntityRelationships, BaseView, CRUD sprocs, permissions)
--
-- Note: Unrelated fresh-install spDelete* regenerations (AIConfiguration,
-- AIPromptRun, AIPrompt, Query) were excluded per migrations/CLAUDE.md.
-- If the hand-written DDL above changes, re-run CodeGen and replace this entire
-- generated section.
-- =============================================================================
/* SQL generated to create new entity MJ: User Connected Account Types */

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
         'd549132e-82b8-4062-96f3-50064713610a',
         'MJ: User Connected Account Types',
         'User Connected Account Types',
         'Metadata-driven registry of supported external connected account types (OAuth2 PKCE, OAuth2, API Key, Personal Access Token) governing org enablement, auth flow configuration, and multi-account support.',
         NULL,
         'UserConnectedAccountType',
         'vwUserConnectedAccountTypes',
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

/* SQL generated to add entity MJ: User Connected Account Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'd549132e-82b8-4062-96f3-50064713610a', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Connected Account Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d549132e-82b8-4062-96f3-50064713610a' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: User Connected Account Bindings */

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
         '4c1492b5-6101-4041-bac1-91b0adb5e622',
         'MJ: User Connected Account Bindings',
         'User Connected Account Bindings',
         'Polymorphic per-user bindings granting specific AI Agents, Applications, or other MJ records scoped access to a user''s connected account. Protected by owner-only Native DB RLS.',
         NULL,
         'UserConnectedAccountBinding',
         'vwUserConnectedAccountBindings',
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

/* SQL generated to add entity MJ: User Connected Account Bindings to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '4c1492b5-6101-4041-bac1-91b0adb5e622', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ADD CONSTRAINT [DF___mj_UserConnectedAccountType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountType */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountType] ADD CONSTRAINT [DF___mj_UserConnectedAccountType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountBinding] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ADD CONSTRAINT [DF___mj_UserConnectedAccountBinding___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
UPDATE [${flyway:defaultSchema}].[UserConnectedAccountBinding] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserConnectedAccountBinding */
ALTER TABLE [${flyway:defaultSchema}].[UserConnectedAccountBinding] ADD CONSTRAINT [DF___mj_UserConnectedAccountBinding___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 28 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '34e58196-7e79-4c20-ac50-bef01181560f' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '34e58196-7e79-4c20-ac50-bef01181560f',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '296a743a-e3e0-43c3-9228-03e41ca4d1c1' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'Name')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '296a743a-e3e0-43c3-9228-03e41ca4d1c1',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'Name',
            'Name',
            'Human-readable display name of the connected account type (for example Microsoft 365, Google, Slack, Zoom).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b71e51bd-8bea-4062-b12f-48231f55c87e' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'Code')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b71e51bd-8bea-4062-b12f-48231f55c87e',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'Code',
            'Code',
            'Unique URL-safe code used in OAuth routes and lookups (for example microsoft365, google, slack, zoom).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9f121219-420c-4f85-8c94-1214c6e8374e' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'Category')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9f121219-420c-4f85-8c94-1214c6e8374e',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'Category',
            'Category',
            'Logical grouping category shown in the Connected Accounts UI (Productivity, Communication, Meetings, CRM, Developer Tools, Project Management, or Other).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7e4c0e5e-2401-4abf-922b-20bd7432b051' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'Description')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7e4c0e5e-2401-4abf-922b-20bd7432b051',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'Description',
            'Description',
            'Plain-English description of what connecting this account type enables for the user.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fc7faff9-0c42-4f7b-847b-b89cb3f95d89' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'IconClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fc7faff9-0c42-4f7b-847b-b89cb3f95d89',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'IconClass',
            'Icon Class',
            'Font Awesome icon class displayed on connected account cards.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '07c42926-38c6-40a5-b68c-af0a37a041f2' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'LogoURL')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '07c42926-38c6-40a5-b68c-af0a37a041f2',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'LogoURL',
            'Logo URL',
            'Optional brand logo image URL for this connected account type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8dce733f-135d-41fa-993e-22f0d2a5432f' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'AuthFlow')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8dce733f-135d-41fa-993e-22f0d2a5432f',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'AuthFlow',
            'Auth Flow',
            'Authentication mechanism used when a user connects an account of this type (OAuth2 PKCE, OAuth2, API Key, or Personal Access Token).',
            'nvarchar',
            60,
            0,
            0,
            0,
            'OAuth2 PKCE',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '99123cf5-d808-40d6-a8e0-29c4e0957077' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'OAuthConfigJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '99123cf5-d808-40d6-a8e0-29c4e0957077',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'OAuthConfigJSON',
            'O Auth Config JSON',
            'JSON configuration defining OAuth endpoints, default scopes, extra authorize parameters, token auth method, and profile field mappings.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8e966705-d0d5-4996-9a8c-255ab533a78a' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'FieldSchemaJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8e966705-d0d5-4996-9a8c-255ab533a78a',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'FieldSchemaJSON',
            'Field Schema JSON',
            'JSON field schema describing user-supplied secret/identity form inputs for API Key and Personal Access Token account types.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3f5f1b6e-a81a-4cda-bcbc-a0c84be20dfa' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'OrgAppCredentialID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3f5f1b6e-a81a-4cda-bcbc-a0c84be20dfa',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'OrgAppCredentialID',
            'Org App Credential ID',
            'Optional MJ: Credentials record supplying the organization-level OAuth client ID, client secret, and tenant ID for this account type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df4cb29e-b89d-4cc6-92df-55c091c37ccb' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'DriverClass')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'df4cb29e-b89d-4cc6-92df-55c091c37ccb',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'DriverClass',
            'Driver Class',
            'Optional ClassFactory driver key for custom connection verification or token refresh logic.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1faf4bde-0dc8-49f3-99aa-fe18b8d42edd' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'IsEnabledForOrg')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '1faf4bde-0dc8-49f3-99aa-fe18b8d42edd',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'IsEnabledForOrg',
            'Is Enabled For Org',
            'Administrator toggle controlling whether users in this organization may connect accounts of this type (defaults to 0 / disabled).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6de041ae-0d46-4d5f-a95c-3f37c1811b27' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'AllowMultiplePerUser')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6de041ae-0d46-4d5f-a95c-3f37c1811b27',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'AllowMultiplePerUser',
            'Allow Multiple Per User',
            'Whether a single user may connect multiple distinct external accounts of this type simultaneously.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a62b07f4-1352-483d-8e7a-2c59ce4b57a9' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'Status')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a62b07f4-1352-483d-8e7a-2c59ce4b57a9',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'Status',
            'Status',
            'Lifecycle status of this connected account type (Active, Deprecated, or Disabled).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '270f510f-0e27-4095-a9cc-aac08220d00b' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '270f510f-0e27-4095-a9cc-aac08220d00b',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a99c19b4-367a-4ff4-8175-935f60ee5aae' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a99c19b4-367a-4ff4-8175-935f60ee5aae',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '496ae0b4-da5b-42a6-80a6-7111b9d5f662' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '496ae0b4-da5b-42a6-80a6-7111b9d5f662',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd0bef883-e565-489b-adb7-82403f73bb5d' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'UserConnectedAccountID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd0bef883-e565-489b-adb7-82403f73bb5d',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'UserConnectedAccountID',
            'User Connected Account ID',
            'Connected account being bound (ON DELETE CASCADE when the connected account is deleted).',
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
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3ef0480b-bc6b-4a4b-a38a-d879bad601fd' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'UserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3ef0480b-bc6b-4a4b-a38a-d879bad601fd',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'UserID',
            'User ID',
            'Denormalized owner UserID matching the parent UserConnectedAccount for owner-only Native DB RLS.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b1610879-b404-4159-ada8-f983184789f2' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'TargetEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b1610879-b404-4159-ada8-f983184789f2',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'TargetEntityID',
            'Target Entity ID',
            'Polymorphic target entity ID (for example MJ: AI Agents or MJ: Applications) that this binding applies to.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c47f29b5-d139-46d2-95fc-6bab88424f5c' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'TargetRecordID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c47f29b5-d139-46d2-95fc-6bab88424f5c',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'TargetRecordID',
            'Target Record ID',
            'Primary key of the target record in TargetEntityID granted access to the connected account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '412e07d2-79ae-488a-9c86-320c2557de1b' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'IsEnabled')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '412e07d2-79ae-488a-9c86-320c2557de1b',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'IsEnabled',
            'Is Enabled',
            'Whether this binding is currently active and permits the target record to use the connected account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '673f4262-6c3c-4c56-b134-e49105102700' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'AllowedScopesJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '673f4262-6c3c-4c56-b134-e49105102700',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
            'AllowedScopesJSON',
            'Allowed Scopes JSON',
            'Optional JSON array of scope strings narrowing the granted scopes that the target record may exercise on this connected account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fdc8441a-0c51-4afa-9eb3-c9b18908c922' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fdc8441a-0c51-4afa-9eb3-c9b18908c922',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cebe51a0-1f01-40bf-a768-8780936030de' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'cebe51a0-1f01-40bf-a768-8780936030de',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9bcbec72-d82a-4716-8082-527fbae3998f' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'TypeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9bcbec72-d82a-4716-8082-527fbae3998f',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'TypeID',
            'Type ID',
            'Connected account type defining the external service and authentication flow for this connection.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4bb0a921-1359-4d77-ac0b-75c7c0b1d540' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'Label')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4bb0a921-1359-4d77-ac0b-75c7c0b1d540',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'Label',
            'Label',
            'Optional user-friendly label distinguishing multiple connected accounts of the same type (for example Work Gmail vs Personal Gmail).',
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

/* SQL text to sync entity unique keys (4 added, 0 updated, 1 removed) */
DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [ID] = '0EE0ADDC-5DEC-4B0E-9716-EE91B2E87171';
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('99ccc92c-a5d1-41e2-b53a-1dd90b7e01ba', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UQ_UserConnectedAccountBinding_Account_Target', 'UserConnectedAccountID,TargetEntityID,TargetRecordID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('060ee86a-2980-4e13-ac4b-fb845e2dff6d', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_User_Type_Ext', 'UserID,TypeID,ExternalAccountID', '([ExternalAccountID] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('bded9364-4dff-444a-9ddd-098fce9e3470', 'D549132E-82B8-4062-96F3-50064713610A', 'UQ_UserConnectedAccountType_Code', 'Code', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('1193b7a3-6a41-4fe1-ab46-bcd377b00a3d', 'D549132E-82B8-4062-96F3-50064713610A', 'UQ_UserConnectedAccountType_Name', 'Name', NULL);

/* SQL text to sync entity indexes (7 added, 0 updated, 1 removed) */
DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [Name] = 'UQ_UserConnectedAccount_User_Provider' AND [Status] = 'Active';
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd44bb3c7-571d-474c-a13d-1f9a725c5b85', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'IDX_UserConnectedAccountBinding_User_Target', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND existing.[Name] = 'IDX_UserConnectedAccountBinding_User_Target');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '86eb6870-6f39-49f3-8f70-fdb4e55368ae', ei.[ID], '3EF0480B-BC6B-4A4B-A38A-D879BAD601FD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'IDX_UserConnectedAccountBinding_User_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ee8bbb40-6834-4bd7-8cc3-298f4ac12480', ei.[ID], 'B1610879-B404-4159-ADA8-F983184789F2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'IDX_UserConnectedAccountBinding_User_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '434259b0-e443-468e-8570-be7bed1ea7e0', ei.[ID], 'C47F29B5-D139-46D2-95FC-6BAB88424F5C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'IDX_UserConnectedAccountBinding_User_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b475892f-603a-4ac3-9f21-839b9644e4e9', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'PK_UserConnectedAccountBinding', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND existing.[Name] = 'PK_UserConnectedAccountBinding');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4b1615ed-5a3c-4998-8f4c-2f93a6f0d7b2', ei.[ID], '496AE0B4-DA5B-42A6-80A6-7111B9D5F662', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'PK_UserConnectedAccountBinding' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd04401d1-2abf-44e2-9336-8b3b2619ea42', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UQ_UserConnectedAccountBinding_Account_Target', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND existing.[Name] = 'UQ_UserConnectedAccountBinding_Account_Target');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5e2fec11-2eab-4aa6-b8ab-621814fbb345', ei.[ID], 'D0BEF883-E565-489B-ADB7-82403F73BB5D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'UQ_UserConnectedAccountBinding_Account_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9b4c682a-5094-4d2b-a588-bf9ec177733f', ei.[ID], 'B1610879-B404-4159-ADA8-F983184789F2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'UQ_UserConnectedAccountBinding_Account_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'acc8cf68-be0c-4286-9934-55d2231e4827', ei.[ID], 'C47F29B5-D139-46D2-95FC-6BAB88424F5C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'UQ_UserConnectedAccountBinding_Account_Target' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8c17ea5e-6921-4884-bebd-6ad82544c642', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_User_Type_Ext', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([ExternalAccountID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'UQ_UserConnectedAccount_User_Type_Ext');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '357a78e1-365e-4bd3-97da-5341ee1078c4', ei.[ID], '27AA51BB-1C72-49D2-B989-A33D8494598D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_User_Type_Ext' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e51924ac-4299-410f-bd0b-e30d7931669d', ei.[ID], '9BCBEC72-D82A-4716-8082-527FBAE3998F', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_User_Type_Ext' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '38aa19c4-48b3-4f49-9411-d2179b9c9593', ei.[ID], '22403823-2228-4025-8072-015834BF6B6A', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_User_Type_Ext' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9a35cd7a-5d70-4cdc-bf48-98169ff7fccf', 'D549132E-82B8-4062-96F3-50064713610A', 'PK_UserConnectedAccountType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND existing.[Name] = 'PK_UserConnectedAccountType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '12aba6ad-ab95-40da-be54-bf72f354a983', ei.[ID], '34E58196-7E79-4C20-AC50-BEF01181560F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND ei.[Name] = 'PK_UserConnectedAccountType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'dd3c5b50-d0b5-4f97-8e3f-1f88aec177eb', 'D549132E-82B8-4062-96F3-50064713610A', 'UQ_UserConnectedAccountType_Code', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND existing.[Name] = 'UQ_UserConnectedAccountType_Code');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f2f9e5bc-64cf-405a-bbad-d056e0a9ef01', ei.[ID], 'B71E51BD-8BEA-4062-B12F-48231F55C87E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND ei.[Name] = 'UQ_UserConnectedAccountType_Code' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '28ba8e63-de62-461f-8b63-55376b469913', 'D549132E-82B8-4062-96F3-50064713610A', 'UQ_UserConnectedAccountType_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND existing.[Name] = 'UQ_UserConnectedAccountType_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '847ea5eb-2446-40aa-b7c8-d39bbe4bdf27', ei.[ID], '296A743A-E3E0-43C3-9228-03E41CA4D1C1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND ei.[Name] = 'UQ_UserConnectedAccountType_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync 7 entity field value row(s) for entity field ID 9F121219-420C-4F85-8C94-1214C6E8374E */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ff934444-ff0d-436f-b343-f74db66b87e7', '9F121219-420C-4F85-8C94-1214C6E8374E', 1, 'CRM', 'CRM', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0c9ecc53-cfbe-46d1-b986-60f36a4fd0dd', '9F121219-420C-4F85-8C94-1214C6E8374E', 2, 'Communication', 'Communication', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('16d37714-764c-4783-8c0e-87b5b153d662', '9F121219-420C-4F85-8C94-1214C6E8374E', 3, 'Developer Tools', 'Developer Tools', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4bd9c50c-9efa-4d9a-80c7-aeb73798a007', '9F121219-420C-4F85-8C94-1214C6E8374E', 4, 'Meetings', 'Meetings', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('641dc5c3-9806-4019-90e6-dac18e600359', '9F121219-420C-4F85-8C94-1214C6E8374E', 5, 'Other', 'Other', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eecf7ca1-8390-4493-a537-128383a816d5', '9F121219-420C-4F85-8C94-1214C6E8374E', 6, 'Productivity', 'Productivity', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('32826644-c468-431a-8027-ced6771d9e53', '9F121219-420C-4F85-8C94-1214C6E8374E', 7, 'Project Management', 'Project Management', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 9F121219-420C-4F85-8C94-1214C6E8374E */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9F121219-420C-4F85-8C94-1214C6E8374E';

/* SQL text to sync 4 entity field value row(s) for entity field ID 8DCE733F-135D-41FA-993E-22F0D2A5432F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cad42bab-fce7-467c-bb72-ef2643778e5f', '8DCE733F-135D-41FA-993E-22F0D2A5432F', 1, 'API Key', 'API Key', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('377f0a52-c4e5-4343-81bf-7520a13add1a', '8DCE733F-135D-41FA-993E-22F0D2A5432F', 2, 'OAuth2', 'OAuth2', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a4ae63ca-dd8a-41a0-a774-8dbab2318a22', '8DCE733F-135D-41FA-993E-22F0D2A5432F', 3, 'OAuth2 PKCE', 'OAuth2 PKCE', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b322a1df-1fc5-4805-a0cc-7923a30c9989', '8DCE733F-135D-41FA-993E-22F0D2A5432F', 4, 'Personal Access Token', 'Personal Access Token', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 8DCE733F-135D-41FA-993E-22F0D2A5432F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='8DCE733F-135D-41FA-993E-22F0D2A5432F';

/* SQL text to sync 3 entity field value row(s) for entity field ID A62B07F4-1352-483D-8E7A-2C59CE4B57A9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a1942577-361e-4cae-a495-58cd28709102', 'A62B07F4-1352-483D-8E7A-2C59CE4B57A9', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fd73b551-5b60-4242-8cd8-2dad86cca266', 'A62B07F4-1352-483D-8E7A-2C59CE4B57A9', 2, 'Deprecated', 'Deprecated', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fdf63f17-e74c-4520-abaa-b9394abec3b4', 'A62B07F4-1352-483D-8E7A-2C59CE4B57A9', 3, 'Disabled', 'Disabled', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A62B07F4-1352-483D-8E7A-2C59CE4B57A9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A62B07F4-1352-483D-8E7A-2C59CE4B57A9';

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


/* Create Entity Relationship: MJ: User Connected Account Types -> MJ: User Connected Accounts (One To Many via TypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '924e017b-3a14-4307-9b26-1f4f9942b41f' OR ([EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND [RelatedEntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityJoinField] = 'TypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('924e017b-3a14-4307-9b26-1f4f9942b41f', 'D549132E-82B8-4062-96F3-50064713610A', 'B37E9516-3933-4B91-899B-9B192F025C71', 'TypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: User Connected Account Bindings (One To Many via TargetEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '00b71d6f-fb5a-43d5-a29b-f5d91dbdd327' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND [RelatedEntityJoinField] = 'TargetEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('00b71d6f-fb5a-43d5-a29b-f5d91dbdd327', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'TargetEntityID', 'One To Many', 1, 1, 117, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: User Connected Account Bindings (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'fe3d8759-cd8e-4ac6-931e-c4fa71e1b94e' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('fe3d8759-cd8e-4ac6-931e-c4fa71e1b94e', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UserID', 'One To Many', 1, 1, 165, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Credentials -> MJ: User Connected Account Types (One To Many via OrgAppCredentialID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '616710f3-b7bd-4f91-917f-15c17809790d' OR ([EntityID] = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND [RelatedEntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND [RelatedEntityJoinField] = 'OrgAppCredentialID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('616710f3-b7bd-4f91-917f-15c17809790d', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'D549132E-82B8-4062-96F3-50064713610A', 'OrgAppCredentialID', 'One To Many', 1, 1, 19, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: User Connected Account Bindings (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a8aa40a3-5f1a-4faa-bb14-e1c1fde366a4' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a8aa40a3-5f1a-4faa-bb14-e1c1fde366a4', 'B37E9516-3933-4B91-899B-9B192F025C71', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UserConnectedAccountID', 'One To Many', 1, 1, 4, GETUTCDATE(), GETUTCDATE())
   END;


/* SQL text to update entity field related entity name field map for entity field ID 3EF0480B-BC6B-4A4B-A38A-D879BAD601FD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='3EF0480B-BC6B-4A4B-A38A-D879BAD601FD', @RelatedEntityNameFieldMap='User';

/* SQL text to update entity field related entity name field map for entity field ID 3F5F1B6E-A81A-4CDA-BCBC-A0C84BE20DFA */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='3F5F1B6E-A81A-4CDA-BCBC-A0C84BE20DFA', @RelatedEntityNameFieldMap='OrgAppCredential';

/* SQL text to update entity field related entity name field map for entity field ID 9BCBEC72-D82A-4716-8082-527FBAE3998F */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='9BCBEC72-D82A-4716-8082-527FBAE3998F', @RelatedEntityNameFieldMap='Type';

/* SQL text to update entity field related entity name field map for entity field ID B1610879-B404-4159-ADA8-F983184789F2 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B1610879-B404-4159-ADA8-F983184789F2', @RelatedEntityNameFieldMap='TargetEntity';

/* Index for Foreign Keys for UserConnectedAccountBinding */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserConnectedAccountID in table UserConnectedAccountBinding
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_UserConnectedAccountID ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] ([UserConnectedAccountID]);

-- Index for foreign key UserID in table UserConnectedAccountBinding
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_UserID ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] ([UserID]);

-- Index for foreign key TargetEntityID in table UserConnectedAccountBinding
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_TargetEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountBinding]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_TargetEntityID ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] ([TargetEntityID]);

/* Base View SQL for MJ: User Connected Account Bindings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: vwUserConnectedAccountBindings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Bindings
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccountBinding
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccountBindings]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountBindings];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountBindings]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJEntity_TargetEntityID.[Name] AS [TargetEntity]
FROM
    [${flyway:defaultSchema}].[UserConnectedAccountBinding] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_TargetEntityID
  ON
    [u].[TargetEntityID] = MJEntity_TargetEntityID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Account Bindings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: Permissions for vwUserConnectedAccountBindings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Account Bindings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: spCreateUserConnectedAccountBinding
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccountBinding
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding]
    @ID uniqueidentifier = NULL,
    @UserConnectedAccountID uniqueidentifier,
    @UserID uniqueidentifier,
    @TargetEntityID uniqueidentifier,
    @TargetRecordID nvarchar(255),
    @IsEnabled bit = NULL,
    @AllowedScopesJSON_Clear bit = 0,
    @AllowedScopesJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountBinding]
            (
                [ID],
                [UserConnectedAccountID],
                [UserID],
                [TargetEntityID],
                [TargetRecordID],
                [IsEnabled],
                [AllowedScopesJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserConnectedAccountID,
                @UserID,
                @TargetEntityID,
                @TargetRecordID,
                ISNULL(@IsEnabled, 1),
                CASE WHEN @AllowedScopesJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedScopesJSON, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountBinding]
            (
                [UserConnectedAccountID],
                [UserID],
                [TargetEntityID],
                [TargetRecordID],
                [IsEnabled],
                [AllowedScopesJSON]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserConnectedAccountID,
                @UserID,
                @TargetEntityID,
                @TargetRecordID,
                ISNULL(@IsEnabled, 1),
                CASE WHEN @AllowedScopesJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedScopesJSON, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Account Bindings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Account Bindings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: spUpdateUserConnectedAccountBinding
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccountBinding
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding]
    @ID uniqueidentifier,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @UserID uniqueidentifier = NULL,
    @TargetEntityID uniqueidentifier = NULL,
    @TargetRecordID nvarchar(255) = NULL,
    @IsEnabled bit = NULL,
    @AllowedScopesJSON_Clear bit = 0,
    @AllowedScopesJSON nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccountBinding]
    SET
        [UserConnectedAccountID] = ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]),
        [UserID] = ISNULL(@UserID, [UserID]),
        [TargetEntityID] = ISNULL(@TargetEntityID, [TargetEntityID]),
        [TargetRecordID] = ISNULL(@TargetRecordID, [TargetRecordID]),
        [IsEnabled] = ISNULL(@IsEnabled, [IsEnabled]),
        [AllowedScopesJSON] = CASE WHEN @AllowedScopesJSON_Clear = 1 THEN NULL ELSE ISNULL(@AllowedScopesJSON, [AllowedScopesJSON]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccountBindings]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountBinding table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccountBinding]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccountBinding];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccountBinding
ON [${flyway:defaultSchema}].[UserConnectedAccountBinding]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccountBinding]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccountBinding] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Account Bindings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Account Bindings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Bindings
-- Item: spDeleteUserConnectedAccountBinding
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccountBinding
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccountBinding]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Account Bindings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserConnectedAccountType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OrgAppCredentialID in table UserConnectedAccountType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountType_OrgAppCredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserConnectedAccountType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrgAppCredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccountType_OrgAppCredentialID ON [${flyway:defaultSchema}].[UserConnectedAccountType] ([OrgAppCredentialID]);

/* Base View SQL for MJ: User Connected Account Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: vwUserConnectedAccountTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserConnectedAccountType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserConnectedAccountTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserConnectedAccountTypes]
AS
SELECT
    u.*,
    MJCredential_OrgAppCredentialID.[Name] AS [OrgAppCredential]
FROM
    [${flyway:defaultSchema}].[UserConnectedAccountType] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_OrgAppCredentialID
  ON
    [u].[OrgAppCredentialID] = MJCredential_OrgAppCredentialID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Connected Account Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: Permissions for vwUserConnectedAccountTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Connected Account Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: spCreateUserConnectedAccountType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserConnectedAccountType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserConnectedAccountType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserConnectedAccountType]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @Code nvarchar(50),
    @Category nvarchar(50),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @LogoURL_Clear bit = 0,
    @LogoURL nvarchar(500) = NULL,
    @AuthFlow nvarchar(30) = NULL,
    @OAuthConfigJSON_Clear bit = 0,
    @OAuthConfigJSON nvarchar(MAX) = NULL,
    @FieldSchemaJSON_Clear bit = 0,
    @FieldSchemaJSON nvarchar(MAX) = NULL,
    @OrgAppCredentialID_Clear bit = 0,
    @OrgAppCredentialID uniqueidentifier = NULL,
    @DriverClass_Clear bit = 0,
    @DriverClass nvarchar(255) = NULL,
    @IsEnabledForOrg bit = NULL,
    @AllowMultiplePerUser bit = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountType]
            (
                [ID],
                [Name],
                [Code],
                [Category],
                [Description],
                [IconClass],
                [LogoURL],
                [AuthFlow],
                [OAuthConfigJSON],
                [FieldSchemaJSON],
                [OrgAppCredentialID],
                [DriverClass],
                [IsEnabledForOrg],
                [AllowMultiplePerUser],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                @Code,
                @Category,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, NULL) END,
                ISNULL(@AuthFlow, 'OAuth2 PKCE'),
                CASE WHEN @OAuthConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@OAuthConfigJSON, NULL) END,
                CASE WHEN @FieldSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@FieldSchemaJSON, NULL) END,
                CASE WHEN @OrgAppCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgAppCredentialID, NULL) END,
                CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, NULL) END,
                ISNULL(@IsEnabledForOrg, 0),
                ISNULL(@AllowMultiplePerUser, 0),
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccountType]
            (
                [Name],
                [Code],
                [Category],
                [Description],
                [IconClass],
                [LogoURL],
                [AuthFlow],
                [OAuthConfigJSON],
                [FieldSchemaJSON],
                [OrgAppCredentialID],
                [DriverClass],
                [IsEnabledForOrg],
                [AllowMultiplePerUser],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                @Code,
                @Category,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, NULL) END,
                CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, NULL) END,
                ISNULL(@AuthFlow, 'OAuth2 PKCE'),
                CASE WHEN @OAuthConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@OAuthConfigJSON, NULL) END,
                CASE WHEN @FieldSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@FieldSchemaJSON, NULL) END,
                CASE WHEN @OrgAppCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgAppCredentialID, NULL) END,
                CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, NULL) END,
                ISNULL(@IsEnabledForOrg, 0),
                ISNULL(@AllowMultiplePerUser, 0),
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Connected Account Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Connected Account Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: spUpdateUserConnectedAccountType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserConnectedAccountType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserConnectedAccountType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Code nvarchar(50) = NULL,
    @Category nvarchar(50) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IconClass_Clear bit = 0,
    @IconClass nvarchar(100) = NULL,
    @LogoURL_Clear bit = 0,
    @LogoURL nvarchar(500) = NULL,
    @AuthFlow nvarchar(30) = NULL,
    @OAuthConfigJSON_Clear bit = 0,
    @OAuthConfigJSON nvarchar(MAX) = NULL,
    @FieldSchemaJSON_Clear bit = 0,
    @FieldSchemaJSON nvarchar(MAX) = NULL,
    @OrgAppCredentialID_Clear bit = 0,
    @OrgAppCredentialID uniqueidentifier = NULL,
    @DriverClass_Clear bit = 0,
    @DriverClass nvarchar(255) = NULL,
    @IsEnabledForOrg bit = NULL,
    @AllowMultiplePerUser bit = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccountType]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Code] = ISNULL(@Code, [Code]),
        [Category] = ISNULL(@Category, [Category]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [IconClass] = CASE WHEN @IconClass_Clear = 1 THEN NULL ELSE ISNULL(@IconClass, [IconClass]) END,
        [LogoURL] = CASE WHEN @LogoURL_Clear = 1 THEN NULL ELSE ISNULL(@LogoURL, [LogoURL]) END,
        [AuthFlow] = ISNULL(@AuthFlow, [AuthFlow]),
        [OAuthConfigJSON] = CASE WHEN @OAuthConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@OAuthConfigJSON, [OAuthConfigJSON]) END,
        [FieldSchemaJSON] = CASE WHEN @FieldSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@FieldSchemaJSON, [FieldSchemaJSON]) END,
        [OrgAppCredentialID] = CASE WHEN @OrgAppCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@OrgAppCredentialID, [OrgAppCredentialID]) END,
        [DriverClass] = CASE WHEN @DriverClass_Clear = 1 THEN NULL ELSE ISNULL(@DriverClass, [DriverClass]) END,
        [IsEnabledForOrg] = ISNULL(@IsEnabledForOrg, [IsEnabledForOrg]),
        [AllowMultiplePerUser] = ISNULL(@AllowMultiplePerUser, [AllowMultiplePerUser]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserConnectedAccountTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserConnectedAccountType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserConnectedAccountType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserConnectedAccountType
ON [${flyway:defaultSchema}].[UserConnectedAccountType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserConnectedAccountType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserConnectedAccountType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Connected Account Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Connected Account Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Connected Account Types
-- Item: spDeleteUserConnectedAccountType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserConnectedAccountType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserConnectedAccountType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserConnectedAccountType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserConnectedAccountType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Connected Account Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountType] TO [cdp_Developer], [cdp_Integration];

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

-- Index for foreign key TypeID in table UserConnectedAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_TypeID'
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
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserConnectedAccount_TypeID ON [${flyway:defaultSchema}].[UserConnectedAccount] ([TypeID]);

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
    MJUser_UserID.[Name] AS [User],
    MJUserConnectedAccountType_TypeID.[Name] AS [Type]
FROM
    [${flyway:defaultSchema}].[UserConnectedAccount] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserConnectedAccountType] AS MJUserConnectedAccountType_TypeID
  ON
    [u].[TypeID] = MJUserConnectedAccountType_TypeID.[ID]
GO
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
    @DisconnectedAt datetimeoffset = NULL,
    @TypeID uniqueidentifier,
    @Label_Clear bit = 0,
    @Label nvarchar(100) = NULL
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
                [DisconnectedAt],
                [TypeID],
                [Label]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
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
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END,
                @TypeID,
                CASE WHEN @Label_Clear = 1 THEN NULL ELSE ISNULL(@Label, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserConnectedAccount]
            (
                [UserID],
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
                [DisconnectedAt],
                [TypeID],
                [Label]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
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
                CASE WHEN @DisconnectedAt_Clear = 1 THEN NULL ELSE ISNULL(@DisconnectedAt, NULL) END,
                @TypeID,
                CASE WHEN @Label_Clear = 1 THEN NULL ELSE ISNULL(@Label, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserConnectedAccounts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];

/* spCreate Permissions for MJ: User Connected Accounts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];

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
    @DisconnectedAt datetimeoffset = NULL,
    @TypeID uniqueidentifier = NULL,
    @Label_Clear bit = 0,
    @Label nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserConnectedAccount]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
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
        [TypeID] = ISNULL(@TypeID, [TypeID]),
        [Label] = CASE WHEN @Label_Clear = 1 THEN NULL ELSE ISNULL(@Label, [Label]) END,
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

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI]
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

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI];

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
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];

/* spDelete Permissions for MJ: User Connected Accounts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];

/* SQL text to insert 4 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6273d76d-e685-41f1-8eeb-427d6190d730' OR (EntityID = 'D549132E-82B8-4062-96F3-50064713610A' AND Name = 'OrgAppCredential')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6273d76d-e685-41f1-8eeb-427d6190d730',
            'D549132E-82B8-4062-96F3-50064713610A', -- Entity: MJ: User Connected Account Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'),
            'OrgAppCredential',
            'Org App Credential',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '65720e7b-e34b-46c0-8049-f2d0fa3eb5b3' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'User')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '65720e7b-e34b-46c0-8049-f2d0fa3eb5b3',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '06a517ef-731c-4155-9c6e-005076827751' OR (EntityID = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND Name = 'TargetEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '06a517ef-731c-4155-9c6e-005076827751',
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622', -- Entity: MJ: User Connected Account Bindings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd7f1e140-2abd-4784-a8a0-2a61de8e5f41' OR (EntityID = 'B37E9516-3933-4B91-899B-9B192F025C71' AND Name = 'Type')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd7f1e140-2abd-4784-a8a0-2a61de8e5f41',
            'B37E9516-3933-4B91-899B-9B192F025C71', -- Entity: MJ: User Connected Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'),
            'Type',
            'Type',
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

/* SQL text to sync entity indexes (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ce84b537-f28f-40a7-9441-770568794175', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_TargetEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_TargetEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ed1e34c0-8af9-4d39-8c90-14c1d2524d8c', ei.[ID], 'B1610879-B404-4159-ADA8-F983184789F2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountBinding_TargetEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7bae1003-da55-49f3-b345-0269231336e5', 'B37E9516-3933-4B91-899B-9B192F025C71', 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_TypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_TypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '923de530-7c04-42c4-af96-0010a20f3292', ei.[ID], '9BCBEC72-D82A-4716-8082-527FBAE3998F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccount_TypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b576723a-ff39-413e-b208-e559cc7314b1', 'D549132E-82B8-4062-96F3-50064713610A', 'IDX_AUTO_MJ_FKEY_UserConnectedAccountType_OrgAppCredentialID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountType_OrgAppCredentialID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1473386-b658-47bc-baf3-fdd5cc19e7dc', ei.[ID], '3F5F1B6E-A81A-4CDA-BCBC-A0C84BE20DFA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserConnectedAccountType_OrgAppCredentialID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

-- =============================================================================
-- Post-CodeGen Security Lockdown (follows V202612041000 precedent so fresh DB
-- installs and upgrades have zero unguarded window prior to metadata sync:
-- Connected Account Types Read-Only for UI/Dev/Integration, Owner-Only RLS &
-- Grants for UserConnectedAccountBinding and UserConnectedAccount)
-- =============================================================================

-- 0. Lock down privileges on UserConnectedAccountType:
--    UI, Developer, and Integration are strictly read-only on vwUserConnectedAccountTypes;
--    zero non-System execute/table/write grants (only System + Owner REST route manage types).
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] FROM [public];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];

-- 1. Lock down DB privileges on owner-only UserConnectedAccountBinding objects
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration], [public];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] TO [cdp_UI];

-- 2. Re-enforce owner-only DB privileges on regenerated UserConnectedAccount objects
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccount] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration], [public];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];

-- 3. Entity caching & tracking flags
UPDATE [${flyway:defaultSchema}].[Entity]
SET [AllowCaching] = 1
WHERE [ID] = 'D549132E-82B8-4062-96F3-50064713610A';

UPDATE [${flyway:defaultSchema}].[Entity]
SET [AllowCaching] = 0,
    [TrustServerCacheCompletely] = 0,
    [TrackRecordChanges] = 0
WHERE [ID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622';

-- 4. Seed owner-only RLS filter for MJ: User Connected Account Bindings
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'DC53835A-6798-4D76-9BCB-1B16B393F49E',
    N'UI: User Connected Account Bindings - Owner Rows',
    N'Restricts UserConnectedAccountBinding rows strictly to the owning user.',
    N'[UserID] = ''{{UserID}}''',
    N'{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'DC53835A-6798-4D76-9BCB-1B16B393F49E' OR [Name] = N'UI: User Connected Account Bindings - Owner Rows'
);

-- 5. EntityPermission lockdown for MJ: User Connected Account Types & Bindings
UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'
  AND r.[Name] = N'UI';

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'
  AND r.[Name] = N'Developer';

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A'
  AND r.[Name] = N'Integration';

UPDATE ep
SET ep.[CanRead] = 0, ep.[CanCreate] = 0, ep.[CanUpdate] = 0, ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND r.[Name] IN (N'Developer', N'Integration');

UPDATE ep
SET ep.[CanRead] = 1, ep.[CanCreate] = 1, ep.[CanUpdate] = 1, ep.[CanDelete] = 1,
    ep.[ReadRLSFilterID] = 'DC53835A-6798-4D76-9BCB-1B16B393F49E',
    ep.[CreateRLSFilterID] = 'DC53835A-6798-4D76-9BCB-1B16B393F49E',
    ep.[UpdateRLSFilterID] = 'DC53835A-6798-4D76-9BCB-1B16B393F49E',
    ep.[DeleteRLSFilterID] = 'DC53835A-6798-4D76-9BCB-1B16B393F49E'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND r.[Name] = N'UI';

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '734599EE-8323-4564-AE32-7AF2E3AD1074', 'D549132E-82B8-4062-96F3-50064713610A', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = 'D549132E-82B8-4062-96F3-50064713610A' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '0B440393-3ADE-4BB3-BE78-DC231EAC17F0', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO
