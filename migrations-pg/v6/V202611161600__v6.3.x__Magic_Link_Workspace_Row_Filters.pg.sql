-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202611161600__v6.3.x__Magic_Link_Workspace_Row_Filters.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- ===================== HAND-FINISHED (lts/6.1 and lts/6.2 backport of #7607) =====================
-- Row filters for the Magic Link Baseline role's grants (see the SQL Server migration header).
--
-- The split converter drops the whole MERGE batch, so this file is written by hand: same fixed
-- IDs, names and descriptions as the SQL Server file. FilterText is next's PostgreSQL variant
-- (PlatformVariants.FilterText.postgresql in next's .phase1-sensitive-rls-filters.json), since the
-- line's RowLevelSecurityFilter has no PlatformVariants column, with one change: the filtered
-- column is wrapped in CAST(... AS uuid), so the filter compares IDs as uuid wherever this line
-- evaluates it (next types those values in the provider instead). Against a uuid column the cast
-- is a no-op. Re-runnable like the source MERGE: an existing row is updated in place.
-- {{IsAnonymous}} is not a filter token on this line, so the '{{IsAnonymous}}' <> '1' clause in both
-- filters is always true and changes nothing. The UserID <> '273910DF-...' (Anonymous user) clause
-- gives anonymous visitors no rows.
INSERT INTO __mj."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText")
VALUES
    ('C05BB9E8-C2F5-4439-A741-CCCC8B3D2FFE', 'Magic Link: Own Workspace Items',
        'Restricts Workspace Items to items in workspaces the current user owns. Workspace Items has no UserID column, so it scopes through the parent Workspace. Anonymous magic-link visitors all share one Anonymous user, so they get no rows rather than each other''s. On this line the IsAnonymous clause has no effect; the UserID clause gives anonymous visitors no rows.',
        'CAST("WorkspaceID" AS uuid) IN (SELECT w."ID" FROM "__mj"."Workspace" w WHERE w."UserID" = ''{{UserID}}'' AND w."UserID" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')'),

    ('5171E177-5260-48BF-AA97-E30E5A9E54E5', 'Magic Link: Own Non-Anonymous Rows by UserID',
        'Restricts access to rows owned by the current user via UserID = ''{{UserID}}'', and gives anonymous magic-link visitors no rows: they all share one Anonymous user, so own-rows would let one visitor see and change another''s. On this line the IsAnonymous clause has no effect; the UserID clause gives anonymous visitors no rows.',
        'CAST("UserID" AS uuid) = ''{{UserID}}'' AND CAST("UserID" AS uuid) <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''')
ON CONFLICT ("ID") DO UPDATE
SET "Name" = EXCLUDED."Name", "Description" = EXCLUDED."Description", "FilterText" = EXCLUDED."FilterText";
