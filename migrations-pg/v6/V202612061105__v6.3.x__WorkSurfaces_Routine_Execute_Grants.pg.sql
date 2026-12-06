-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612061105__v6.3.x__WorkSurfaces_Routine_Execute_Grants.sql
-- Generated deterministically by @memberjunction/sqlglot-ts MJPostgresTranspiler.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

REVOKE EXECUTE ON ROUTINE __mj."spCreateUserWorkSurfacePreference" FROM PUBLIC /* ============================================================================= */ /* Chief of Staff Work Surfaces Hardening (F7): */ /* Enforce Exact Routine EXECUTE Grants After CodeGen Sproc Recreation */ /* Runs after V202612061100's CodeGen tail recreates spCreateUserWorkSurfacePreference */ /* and spUpdateUserWorkSurfacePreference (for AdminOptedInByUserID, AdminOptedInAt, */ /* UserOptedOutAt). Strips default PUBLIC EXECUTE (required on PostgreSQL where new */ /* functions grant EXECUTE to PUBLIC by default) and aligns role EXECUTE privileges */ /* strictly with EntityPermission on both SQL Server and PostgreSQL. */ /* ============================================================================= */;
REVOKE EXECUTE ON ROUTINE __mj."spUpdateUserWorkSurfacePreference" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spDeleteUserWorkSurfacePreference" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spCreateWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spUpdateWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spDeleteWorkActivity" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spCreateWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spUpdateWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spDeleteWorkSurfaceType" FROM PUBLIC;
REVOKE EXECUTE ON ROUTINE __mj."spCreateUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spUpdateUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spDeleteUserWorkSurfacePreference" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spCreateWorkActivity" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spUpdateWorkActivity" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spDeleteWorkActivity" FROM "cdp_Developer", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spCreateWorkSurfaceType" FROM "cdp_UI", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spUpdateWorkSurfaceType" FROM "cdp_UI", "cdp_Integration";
REVOKE EXECUTE ON ROUTINE __mj."spDeleteWorkSurfaceType" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
GRANT EXECUTE ON ROUTINE __mj."spCreateUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE __mj."spUpdateUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE __mj."spDeleteUserWorkSurfacePreference" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE __mj."spUpdateWorkActivity" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE __mj."spDeleteWorkActivity" TO "cdp_UI";
GRANT EXECUTE ON ROUTINE __mj."spCreateWorkSurfaceType" TO "cdp_Developer";
GRANT EXECUTE ON ROUTINE __mj."spUpdateWorkSurfaceType" TO "cdp_Developer";
