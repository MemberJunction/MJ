-- ============================================================================
-- PostgreSQL counterpart of V202612091510__v6.3.x__Revoke_Notetaker_Session_Sensitive_Role_Grants.sql
-- ============================================================================
-- Idempotently enforces least-privilege grants on "__mj"."vwNotetakerSessions"
-- (SELECT for cdp_UI only; revoked from PUBLIC, cdp_Developer, cdp_Integration).
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('__mj."vwNotetakerSessions"') IS NOT NULL THEN
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM PUBLIC; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
    BEGIN GRANT SELECT ON "__mj"."vwNotetakerSessions" TO "cdp_UI"; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;
  END IF;
END $$;
