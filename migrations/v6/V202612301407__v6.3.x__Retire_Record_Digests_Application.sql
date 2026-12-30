-- ============================================================================
-- MemberJunction v6.3.x Migration
-- Retire Standalone "Record Digests" Application (ID: 9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10)
--
-- Record Digests surfaces are relocated to their native MJExplorer homes:
--   1. Record Dossier Viewer + On-Demand Generate -> Entity Record Forms (toolbar + drawer + panel)
--   2. Digest Types & Multi-App Sources Studio    -> Knowledge Hub -> Digests tab
--   3. Record Processes Work Queue Dashboard      -> Admin -> System & Dev -> Record Processes
--
-- Preserves ALL Record Digest schema tables, entities, prompts, and Remote Operations intact.
-- Handles all incoming foreign keys to [__mj].[Application] safely and idempotently.
-- ============================================================================

DECLARE @AppID UNIQUEIDENTIFIER = '9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10';
DECLARE @KnowledgeHubAppID UNIQUEIDENTIFIER = '1B8A5C3D-7E2F-4A9B-8C1D-3E5F7A9B2C4D';
DECLARE @HomeAppID UNIQUEIDENTIFIER = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E';
DECLARE @FallbackAppID UNIQUEIDENTIFIER;

IF EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Application] WHERE [ID] = @AppID)
BEGIN
    -- Resolve a surviving target application for NOT NULL app-scoped references (prefer Knowledge Hub, then Home, then any surviving app)
    SELECT TOP 1 @FallbackAppID = [ID]
    FROM [${flyway:defaultSchema}].[Application]
    WHERE [ID] <> @AppID
    ORDER BY
        CASE
            WHEN [ID] = @KnowledgeHubAppID THEN 0
            WHEN [ID] = @HomeAppID THEN 1
            ELSE 2
        END,
        [ID];

    -- 1. Migrate retained user content to Global scope (satisfying CK_Conversation_ScopeAppBinding & CK_Dashboard_Scope)
    UPDATE [${flyway:defaultSchema}].[Conversation]
    SET [ApplicationScope] = 'Global',
        [ApplicationID] = NULL
    WHERE [ApplicationID] = @AppID;

    UPDATE [${flyway:defaultSchema}].[Dashboard]
    SET [Scope] = 'Global',
        [ApplicationID] = NULL
    WHERE [ApplicationID] = @AppID;

    -- 2. Remove disposable app-scoped user preferences & magic-link join rows
    DELETE FROM [${flyway:defaultSchema}].[DashboardUserPreference]
    WHERE [ApplicationID] = @AppID;

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteApplication]
    WHERE [ApplicationID] = @AppID;

    -- 3. Re-point NOT NULL app-scoped widget instances and magic-link invites to surviving fallback app (or remove if none exists)
    IF @FallbackAppID IS NOT NULL
    BEGIN
        UPDATE [${flyway:defaultSchema}].[ConversationWidgetInstance]
        SET [ApplicationID] = @FallbackAppID
        WHERE [ApplicationID] = @AppID;

        UPDATE [${flyway:defaultSchema}].[MagicLinkInvite]
        SET [ApplicationID] = @FallbackAppID
        WHERE [ApplicationID] = @AppID;
    END
    ELSE
    BEGIN
        DELETE FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [ApplicationID] = @AppID;

        DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteAllowedDomain]
        WHERE [InviteID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[MagicLinkInvite] WHERE [ApplicationID] = @AppID);

        DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteAllowedPath]
        WHERE [InviteID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[MagicLinkInvite] WHERE [ApplicationID] = @AppID);

        DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteRole]
        WHERE [InviteID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[MagicLinkInvite] WHERE [ApplicationID] = @AppID);

        DELETE FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @AppID;
    END

    -- 4. Remove per-user and application metadata rows in strict FK dependency order
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity]
    WHERE [UserApplicationID] IN (
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[UserApplication]
        WHERE [ApplicationID] = @AppID
    );

    DELETE FROM [${flyway:defaultSchema}].[UserApplication]
    WHERE [ApplicationID] = @AppID;

    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity]
    WHERE [ApplicationID] = @AppID;

    DELETE FROM [${flyway:defaultSchema}].[ApplicationSetting]
    WHERE [ApplicationID] = @AppID;

    DELETE FROM [${flyway:defaultSchema}].[ApplicationRole]
    WHERE [ApplicationID] = @AppID;

    DELETE FROM [${flyway:defaultSchema}].[Application]
    WHERE [ID] = @AppID;
END
GO
