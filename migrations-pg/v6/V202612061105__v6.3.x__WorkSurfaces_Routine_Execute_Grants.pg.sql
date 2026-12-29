-- @mj-pg-provenance: split-bake v1 (mj migrate convert --split --bake-codegen)
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612061105__v6.3.x__WorkSurfaces_Routine_Execute_Grants.sql
-- Generated deterministically by @memberjunction/sqlglot-ts MJPostgresTranspiler.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- Explicit base-table privileges so security_invoker views (vwUserWorkSurfacePreferences,
-- vwWorkActivities) never depend on ALTER DEFAULT PRIVILEGES from whichever role built the DB.
REVOKE ALL ON TABLE "__mj"."UserWorkSurfacePreference" FROM PUBLIC, "cdp_Developer", "cdp_Integration";
REVOKE ALL ON TABLE "__mj"."WorkActivity" FROM PUBLIC, "cdp_Developer", "cdp_Integration";
GRANT SELECT ON TABLE "__mj"."UserWorkSurfacePreference" TO "cdp_UI";
GRANT SELECT ON TABLE "__mj"."WorkActivity" TO "cdp_UI";
GRANT SELECT ON TABLE "__mj"."WorkSurfaceType" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

REVOKE SELECT ON "__mj"."vwUserWorkSurfacePreferences" FROM PUBLIC;
REVOKE SELECT ON "__mj"."vwUserWorkSurfacePreferences" FROM "cdp_Developer", "cdp_Integration";
REVOKE SELECT ON "__mj"."vwWorkActivities" FROM PUBLIC;
REVOKE SELECT ON "__mj"."vwWorkActivities" FROM "cdp_Developer", "cdp_Integration";
GRANT SELECT ON "__mj"."vwUserWorkSurfacePreferences" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwWorkActivities" TO "cdp_UI";
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateUserWorkSurfacePreference" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateUserWorkSurfacePreference" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteUserWorkSurfacePreference" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateWorkActivity" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateWorkActivity" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteWorkActivity" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spCreateWorkSurfaceType" FROM "cdp_UI", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spUpdateWorkSurfaceType" FROM "cdp_UI", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE "__mj"."spDeleteWorkSurfaceType" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
GRANT EXECUTE ON ROUTINE "__mj"."spCreateUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE "__mj"."spUpdateUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE "__mj"."spDeleteUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE "__mj"."spUpdateWorkActivity" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE "__mj"."spDeleteWorkActivity" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE "__mj"."spCreateWorkSurfaceType" TO "cdp_Developer";
GRANT EXECUTE ON ROUTINE "__mj"."spUpdateWorkSurfaceType" TO "cdp_Developer";
