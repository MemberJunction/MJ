-- =============================================================================
-- Chief of Staff Work Surfaces Hardening (F7 & SF3):
-- Enforce Exact View SELECT & Routine EXECUTE Grants After CodeGen Recreation
--
-- Runs after V202612061100's CodeGen tail recreates vwUserWorkSurfacePreferences,
-- spCreateUserWorkSurfacePreference, and spUpdateUserWorkSurfacePreference (for
-- AdminOptedInByUserID, AdminOptedInAt, UserOptedOutAt).
-- 1. Strips SELECT on vwUserWorkSurfacePreferences and vwWorkActivities from
--    PUBLIC, cdp_Developer, and cdp_Integration (retaining cdp_UI only) and
--    explicitly revokes base-table privileges on UserWorkSurfacePreference and
--    WorkActivity from PUBLIC, cdp_Developer, and cdp_Integration (SQL Server
--    views use ownership chaining so cdp_UI needs no base-table SELECT on SQL
--    Server; the PostgreSQL counterpart explicitly grants base-table SELECT to
--    cdp_UI for security_invoker views).
-- 2. Strips default PUBLIC EXECUTE (required on PostgreSQL where new functions
--    grant EXECUTE to PUBLIC by default) and aligns role EXECUTE privileges
--    strictly with EntityPermission on both SQL Server and PostgreSQL.
-- =============================================================================

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[WorkActivity] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[WorkActivity] FROM [cdp_Developer], [cdp_Integration];

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] TO [cdp_UI];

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
