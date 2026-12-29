-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from SQL Server using TypeScript conversion pipeline
-- ============================================================================

-- Extensions
-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).

-- Schema
--
-- The schema name is emitted UNQUOTED, so PostgreSQL folds it to lowercase. That is deliberate and
-- self-consistent: everything downstream in a converted migration refers to it unquoted too, so
-- both definition and lookup land on the same folded name.
--
-- DOWNSTREAM NOTE for the build engineer: a PostgreSQL database that was populated by an EARLIER
-- converter — one that emitted a quoted, case-preserved name — already holds that mixed-case
-- schema: for a target named MySchema_Name, the quoted "MySchema_Name". Re-converting against
-- that database creates a SECOND, empty schema myschema_name rather than reusing the existing
-- one, because IF NOT EXISTS compares the folded name and finds no match. The repo's own committed
-- migrations-pg files are unaffected (the only quoted CREATE SCHEMAs there are the four pg_dump
-- baselines, which this path does not produce), so this is an open-app / downstream concern, not
-- one for this repo's Flyway history.
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;

-- Ensure backslashes in string literals are treated literally (not as escape sequences)
SET standard_conforming_strings = on;

-- NOTE: Earlier converter versions made INTEGER to BOOLEAN cast implicit by
-- modifying the system catalog so SS-style INSERT INTO bool_col VALUES (1)
-- would work. That modification required pg_catalog write privileges, which
-- managed PG (RDS, Aurora, Cloud SQL, Azure) does not grant. As of v5.30 all
-- bulk INSERTs are emitted with native TRUE/FALSE values directly, so the
-- cast modification is no longer needed. Removed to support managed-PG
-- installs out of the box.


-- ===================== Data (INSERT/UPDATE/DELETE) =====================

-- =============================================================================
-- Reassert Sensitive Entity Metadata Permissions and SQL Role Grants
-- =============================================================================
-- Aligns Developer and Integration EntityPermission rows on the four owner-only
-- and system-only entities audited by CheckSensitiveEntityDatabasePrivileges
-- (IT229.WS4) to CanCreate=0, CanRead=0, CanUpdate=0, CanDelete=0 so subsequent
-- mj codegen runs never re-grant cdp_Developer / cdp_Integration privileges on
-- their views or CRUD routines, and revokes any excess SQL grants on those
-- views and routines.
-- =============================================================================

UPDATE __mj."EntityPermission" AS ep
   SET "CanCreate" = FALSE,
       "CanRead" = FALSE,
       "CanUpdate" = FALSE,
       "CanDelete" = FALSE
  FROM
	__mj."Entity" e,
	__mj."Role" r
WHERE
	e."ID" = ep."EntityID"
	AND r."ID" = ep."RoleID"
	AND e."Name" IN (
           'MJ: AI Agent Suggestions',
           'MJ: AI Agent User Policies',
           'MJ: AI Agent User Policy Communication Channels',
           'MJ: Communication Subscriptions'
       )
   AND r."Name" IN ('Developer', 'Integration')
   AND ep."Type" = 'Allow';


-- ===================== Grants =====================

DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentSuggestions" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentSuggestions" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentSuggestion" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentSuggestion" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentSuggestion" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentSuggestion" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentSuggestion" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentSuggestion" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicies" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicies" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentUserPolicy" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentUserPolicy" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentUserPolicy" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicyCommunicationChannels" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwAIAgentUserPolicyCommunicationChannels" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentUserPolicyCommunicationChannel" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateAIAgentUserPolicyCommunicationChannel" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentUserPolicyCommunicationChannel" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateAIAgentUserPolicyCommunicationChannel" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentUserPolicyCommunicationChannel" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteAIAgentUserPolicyCommunicationChannel" FROM "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwCommunicationSubscriptions" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE SELECT, INSERT, UPDATE, DELETE ON __mj."vwCommunicationSubscriptions" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateCommunicationSubscription" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spCreateCommunicationSubscription" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateCommunicationSubscription" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spUpdateCommunicationSubscription" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteCommunicationSubscription" FROM PUBLIC; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN REVOKE EXECUTE ON FUNCTION __mj."spDeleteCommunicationSubscription" FROM "cdp_UI", "cdp_Developer", "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;