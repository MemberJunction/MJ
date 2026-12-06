-- =============================================================================
-- Chief of Staff Work Surfaces Hardening (F7):
-- Enforce Exact Routine EXECUTE Grants After CodeGen Sproc Recreation
--
-- Runs after V202612061100's CodeGen tail recreates spCreateUserWorkSurfacePreference
-- and spUpdateUserWorkSurfacePreference (for AdminOptedInByUserID, AdminOptedInAt,
-- UserOptedOutAt). Strips default PUBLIC EXECUTE (required on PostgreSQL where new
-- functions grant EXECUTE to PUBLIC by default) and aligns role EXECUTE privileges
-- strictly with EntityPermission on both SQL Server and PostgreSQL.
-- =============================================================================

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkSurfaceType] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkSurfaceType] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkSurfaceType] FROM PUBLIC;

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkSurfaceType] FROM [cdp_UI], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkSurfaceType] FROM [cdp_UI], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkSurfaceType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkSurfaceType] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkSurfaceType] TO [cdp_Developer];
GO
