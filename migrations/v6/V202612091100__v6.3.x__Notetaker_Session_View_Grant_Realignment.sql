-- =============================================================================
-- Notetaker Session view grant realignment
--
-- V202612091045__v6.3.x__Notetaker_Live_Call_Agent.sql regenerated
-- vwNotetakerSessions and its CodeGen tail re-granted SELECT to cdp_Developer
-- and cdp_Integration. That undid the alignment in
-- V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants.sql, which
-- left SELECT on this view to cdp_UI only.
--
-- The authoritative entity permissions
-- (metadata/entity-permissions/.transcript-notetaker-permissions.json) give
-- the Developer and Integration roles CanRead = false on MJ: Notetaker
-- Sessions, so neither database role should hold SELECT on the view. The
-- work-surfaces-security.WS4 grant audit fails on SQL Server until this runs.
--
-- cdp_UI keeps SELECT. The base table and CRUD routine grants from
-- V202612091045 already match metadata and are unchanged.
-- =============================================================================

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_Developer], [cdp_Integration];
