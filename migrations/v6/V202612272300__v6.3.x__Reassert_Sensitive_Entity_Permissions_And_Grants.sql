-- =============================================================================
-- Reassert Sensitive Entity Metadata Permissions and SQL Role Grants
-- =============================================================================
-- Aligns Developer and Integration EntityPermission rows on the four owner-only
-- and system-only entities audited by CheckSensitiveEntityDatabasePrivileges
-- (IT229.WS4) to CanCreate=0, CanRead=0, CanUpdate=0, CanDelete=0 so subsequent
-- mj codegen runs never re-grant cdp_Developer / cdp_Integration privileges on
-- their views or CRUD routines, and revokes any excess SQL grants on those
-- views and routines.
-- =============================================================================

UPDATE ep
   SET ep.[CanCreate] = 0,
       ep.[CanRead]   = 0,
       ep.[CanUpdate] = 0,
       ep.[CanDelete] = 0
  FROM [${flyway:defaultSchema}].[EntityPermission] ep
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
 WHERE e.[Name] IN (
           N'MJ: AI Agent Suggestions',
           N'MJ: AI Agent User Policies',
           N'MJ: AI Agent User Policy Communication Channels',
           N'MJ: Communication Subscriptions'
       )
   AND r.[Name] IN (N'Developer', N'Integration')
   AND ep.[Type] = N'Allow';
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GO
