-- =============================================================================
-- Reassert Sensitive Entity Database Role Grants for Conversations IS-A Family
-- (#6805 PR 1 / IT229.WS4 parity with V202612150620)
--
-- V202612222010 regenerated vwComments, vwFieldSuggestions, vwAgentChannels,
-- and their CRUD procedures via CodeGen. SQL Server CodeGen grants SELECT on
-- generated views to all roles with an EntityPermission row (including explicit
-- CanRead = 0 rows for cdp_Developer / cdp_Integration on MJ: Comments and
-- MJ: Field Suggestions). This follow-up migration reasserts the exact
-- post-V202612150620 role grants outside any CodeGen-generated section and
-- revokes base-table DELETE on AgentChannel (granted by V202612220851 while
-- AgentChannel was still DeleteType = 'Hard') from cdp_Developer / cdp_Integration.
-- =============================================================================

-- MJ: Comments
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwComments]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwComments] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
GO

-- MJ: Field Suggestions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwFieldSuggestions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] TO [cdp_UI];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
GO

-- MJ: Agent Channels
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AgentChannel]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE DELETE ON [${flyway:defaultSchema}].[AgentChannel] FROM [cdp_Developer], [cdp_Integration];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAgentChannels]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannels] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
GO
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAgentChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] TO [cdp_Developer], [cdp_Integration];
END;
GO
