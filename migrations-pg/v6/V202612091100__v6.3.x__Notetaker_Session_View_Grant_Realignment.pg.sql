-- =============================================================================
-- PostgreSQL counterpart of V202612091100__v6.3.x__Notetaker_Session_View_Grant_Realignment.sql
--
-- Idempotently revokes excess privileges on "__mj"."vwNotetakerSessions" from
-- cdp_Developer and cdp_Integration (leaving SELECT on cdp_UI only).
-- =============================================================================

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerSessions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;
