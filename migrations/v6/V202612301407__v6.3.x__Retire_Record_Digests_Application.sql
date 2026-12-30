-- ============================================================================
-- MemberJunction v6.3.x Migration
-- Retire Standalone "Record Digests" Application (ID: 9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10)
--
-- Record Digests surfaces are relocated to their native MJExplorer homes:
--   1. Record Dossier Viewer + On-Demand Generate -> Entity Record Forms (toolbar + MJ Doc drawer + panel)
--   2. Digest Types & Multi-App Sources Studio    -> Knowledge Hub -> Digests tab
--   3. Record Processes Work Queue Dashboard      -> Admin -> System & Dev -> Record Processes
--
-- Preserves ALL Record Digest schema tables, entities, prompts, and Remote Operations intact.
-- Handles all incoming foreign keys to [__mj].[Application] safely and idempotently without
-- silently transferring MagicLinkInvite access grants to unrelated applications.
-- ============================================================================

DECLARE @AppID UNIQUEIDENTIFIER = '9E4C7A12-6D3B-4F88-B912-3A6E5C8D4F10';
DECLARE @KnowledgeHubAppID UNIQUEIDENTIFIER = '796EB8B2-B392-428B-839C-E9637C3D7EDB';
DECLARE @HomeAppID UNIQUEIDENTIFIER = '5D0419BD-21AE-44DD-BC87-DCE0819860F5';
DECLARE @WidgetFallbackAppID UNIQUEIDENTIFIER;

IF EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Application] WHERE [ID] = @AppID)
BEGIN
    -- Resolve intentional destination for retained widget instances ONLY (verified Knowledge Hub, then Home)
    SELECT TOP 1 @WidgetFallbackAppID = [ID]
    FROM [${flyway:defaultSchema}].[Application]
    WHERE [ID] IN (@KnowledgeHubAppID, @HomeAppID)
    ORDER BY
        CASE
            WHEN [ID] = @KnowledgeHubAppID THEN 0
            ELSE 1
        END;

    -- 1. Migrate retained user content to Global scope (satisfying CK_Conversation_ScopeAppBinding & CK_Dashboard_Scope)
    UPDATE [${flyway:defaultSchema}].[Conversation]
    SET [ApplicationScope] = 'Global',
        [ApplicationID] = NULL
    WHERE [ApplicationID] = @AppID;

    UPDATE [${flyway:defaultSchema}].[Dashboard]
    SET [Scope] = 'Global',
        [ApplicationID] = NULL
    WHERE [ApplicationID] = @AppID;

    -- 2. Remove disposable app-scoped user preferences
    DELETE FROM [${flyway:defaultSchema}].[DashboardUserPreference]
    WHERE [ApplicationID] = @AppID;

    -- 3. Revoke & remove MagicLinkInvite rows targeting the retired app without transferring grants,
    --    while preserving MagicLinkRedemption audit history by nulling its nullable InviteID reference.
    UPDATE [${flyway:defaultSchema}].[MagicLinkInvite]
    SET [Status] = 'Revoked'
    WHERE [ApplicationID] = @AppID
      AND [Status] = 'Active';

    UPDATE [${flyway:defaultSchema}].[MagicLinkRedemption]
    SET [InviteID] = NULL
    WHERE [InviteID] IN (
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @AppID
    );

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteAllowedDomain]
    WHERE [InviteID] IN (
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @AppID
    );

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteAllowedPath]
    WHERE [InviteID] IN (
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @AppID
    );

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteRole]
    WHERE [InviteID] IN (
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @AppID
    );

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInviteApplication]
    WHERE [ApplicationID] = @AppID
       OR [InviteID] IN (
            SELECT [ID]
            FROM [${flyway:defaultSchema}].[MagicLinkInvite]
            WHERE [ApplicationID] = @AppID
       );

    DELETE FROM [${flyway:defaultSchema}].[MagicLinkInvite]
    WHERE [ApplicationID] = @AppID;

    -- 4. Re-point ConversationWidgetInstance to verified Knowledge Hub / Home if present, else delete
    IF @WidgetFallbackAppID IS NOT NULL
    BEGIN
        UPDATE [${flyway:defaultSchema}].[ConversationWidgetInstance]
        SET [ApplicationID] = @WidgetFallbackAppID
        WHERE [ApplicationID] = @AppID;
    END
    ELSE
    BEGIN
        DELETE FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [ApplicationID] = @AppID;
    END

    -- 5. Remove per-user and application metadata rows in strict FK dependency order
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
