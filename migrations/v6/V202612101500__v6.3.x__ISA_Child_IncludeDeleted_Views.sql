-- =============================================================================
-- IS-A Child IncludeDeleted Views for existing Soft-Delete Hierarchies (#6805 PR 1)
--
-- MJ: Conversations uses DeleteType = 'Soft' (enabled in V202612061200).
-- Its IS-A child entities (MJ: Comments, MJ: Agent Channels) therefore have
-- HasSoftDeleteInHierarchy = true, so FindISAChildEntity / FindISAChildEntities
-- with { includeDeleted: true } probes their PK-only `<BaseView>_IncludeDeleted`
-- views.
--
-- Creates both PK-only views and aligns their SELECT grants with the sensitive-
-- entity role grants in V202612080031 (cdp_UI on vwComments_IncludeDeleted;
-- cdp_UI, cdp_Developer, cdp_Integration on vwAgentChannels_IncludeDeleted).
-- =============================================================================

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwComments_IncludeDeleted]
AS
SELECT
    [ID]
FROM
    [${flyway:defaultSchema}].[Comment];
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwComments_IncludeDeleted] TO [cdp_UI];
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAgentChannels_IncludeDeleted]
AS
SELECT
    [ID]
FROM
    [${flyway:defaultSchema}].[AgentChannel];
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels_IncludeDeleted] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GO
