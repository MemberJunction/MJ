-- ============================================================================
-- Revoke excess SELECT grants on sensitive view vwNotetakerSessions
-- ============================================================================
-- V202612091045__v6.3.x__Notetaker_Live_Call_Agent.sql dropped and recreated
-- vwNotetakerSessions with CodeGen's default role grants (cdp_UI,
-- cdp_Developer, cdp_Integration), inadvertently re-granting SELECT to
-- cdp_Developer and cdp_Integration after V202612070915 revoked them.
-- Restore least-privilege grants matching V202612070915 and the PostgreSQL
-- counterpart of V202612091045: SELECT for cdp_UI only.
-- ============================================================================

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_Developer], [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessions] TO [cdp_UI];
GO
