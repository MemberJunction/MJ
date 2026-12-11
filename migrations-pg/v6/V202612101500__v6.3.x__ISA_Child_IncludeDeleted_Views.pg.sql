-- =============================================================================
-- PostgreSQL counterpart of V202612101500__v6.3.x__ISA_Child_IncludeDeleted_Views.sql
--
-- Creates PK-only `<BaseView>_IncludeDeleted` views for MJ: Comments and
-- MJ: Agent Channels (IS-A children of soft-delete entity MJ: Conversations)
-- and aligns SELECT grants with V202612080031.
-- =============================================================================

CREATE OR REPLACE VIEW "__mj"."vwComments_IncludeDeleted"
AS
SELECT
    "ID"
FROM
    "__mj"."Comment";

DO $$
BEGIN
    IF to_regclass('__mj."vwComments_IncludeDeleted"') IS NOT NULL THEN
        BEGIN GRANT SELECT ON "__mj"."vwComments_IncludeDeleted" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    END IF;
END $$;

CREATE OR REPLACE VIEW "__mj"."vwAgentChannels_IncludeDeleted"
AS
SELECT
    "ID"
FROM
    "__mj"."AgentChannel";

DO $$
BEGIN
    IF to_regclass('__mj."vwAgentChannels_IncludeDeleted"') IS NOT NULL THEN
        BEGIN GRANT SELECT ON "__mj"."vwAgentChannels_IncludeDeleted" TO "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    END IF;
END $$;
