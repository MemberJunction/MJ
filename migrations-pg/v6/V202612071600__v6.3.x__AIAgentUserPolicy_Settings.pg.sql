-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612071600__v6.3.x__AIAgentUserPolicy_Settings.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."AIAgentUserPolicy"
ADD COLUMN "Settings" TEXT NULL /* Add structured JSON Settings column to AIAgentUserPolicy for agent-specific user policy settings */ /* shaped by AIAgent.Configuration.UserPolicySettingsSchema (IAgentUserPolicySettings). */;

COMMENT ON COLUMN __mj."AIAgentUserPolicy"."Settings" IS 'Structured JSON settings bag (IAgentUserPolicySettings) holding agent-specific user policy values shaped by the base agent''s AIAgent.Configuration.UserPolicySettingsSchema.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1ff8f1d7-b39c-4571-8e5f-aa6a8389b3a2' OR ("EntityID" = '62925804-D598-45A7-A338-B2604AE96F11' AND "Name" = 'Settings')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1ff8f1d7-b39c-4571-8e5f-aa6a8389b3a2', '62925804-D598-45A7-A338-B2604AE96F11' /* Entity: MJ: AI Agent User Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '62925804-D598-45A7-A338-B2604AE96F11'), 'Settings', 'Settings', 'Structured JSON settings bag (IAgentUserPolicySettings) holding agent-specific user policy values shaped by the base agent''s AIAgent.Configuration.UserPolicySettingsSchema.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent User Policies
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentUserPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_user_policy_agent_id"
            ON "__mj"."AIAgentUserPolicy" ("AgentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentUserPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_user_policy_user_id"
            ON "__mj"."AIAgentUserPolicy" ("UserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentUserPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PreferredPersonaID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_user_policy_preferred_persona_id"
            ON "__mj"."AIAgentUserPolicy" ("PreferredPersonaID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentUserPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HomeConversationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_user_policy_home_conversation_id"
            ON "__mj"."AIAgentUserPolicy" ("HomeConversationID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent User Policies
-- Item: vwAIAgentUserPolicies
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent User Policies
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIAgentUserPolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIAgentUserPolicies"
AS
SELECT
    a.*,
    MJAIAgent_AgentID."Name" AS "Agent",
    MJUser_UserID."Name" AS "User",
    MJAIPersona_PreferredPersonaID."Name" AS "PreferredPersona",
    MJConversation_HomeConversationID."Name" AS "HomeConversation"
FROM
    "__mj"."AIAgentUserPolicy" AS a
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "a"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."AIPersona" AS MJAIPersona_PreferredPersonaID
  ON
    "a"."PreferredPersonaID" = MJAIPersona_PreferredPersonaID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_HomeConversationID
  ON
    "a"."HomeConversationID" = MJConversation_HomeConversationID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIAgentUserPolicies'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgentUserPolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgentUserPolicies'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgentUserPolicies');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAIAgentUserPolicies'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAIAgentUserPolicies'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAIAgentUserPolicies" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgentUserPolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgentUserPolicies'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgentUserPolicies');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentUserPolicies" FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentUserPolicies" FROM "cdp_Developer", "cdp_Integration";
REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentUserPolicies" FROM "cdp_UI";
GRANT SELECT ON "__mj"."vwAIAgentUserPolicies" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent User Policies
-- Item: spCreateAIAgentUserPolicy
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIAgentUserPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIAgentUserPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIAgentUserPolicy"(
    p_id UUID DEFAULT NULL,
    p_agentid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_displaynameoverride_clear boolean DEFAULT false,
    p_displaynameoverride varchar(100) DEFAULT NULL,
    p_preferredpersonaid_clear boolean DEFAULT false,
    p_preferredpersonaid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_onboardingstatus varchar(20) DEFAULT NULL,
    p_onboardedat_clear boolean DEFAULT false,
    p_onboardedat TIMESTAMPTZ DEFAULT NULL,
    p_coordinationmode varchar(20) DEFAULT NULL,
    p_defaultdataaccessmode varchar(20) DEFAULT NULL,
    p_emailchannelmode varchar(20) DEFAULT NULL,
    p_phonechannelmode varchar(20) DEFAULT NULL,
    p_messagingchannelmode varchar(20) DEFAULT NULL,
    p_calendarchannelmode varchar(30) DEFAULT NULL,
    p_allowinteragentcoordination BOOLEAN DEFAULT NULL,
    p_requireapprovalforexternalcomms BOOLEAN DEFAULT NULL,
    p_requireapprovalforfinancials BOOLEAN DEFAULT NULL,
    p_requireapprovalfordestructiveactions BOOLEAN DEFAULT NULL,
    p_autoapproveamountthreshold_clear boolean DEFAULT false,
    p_autoapproveamountthreshold decimal(18, 2) DEFAULT NULL,
    p_entityaccessrules_clear boolean DEFAULT false,
    p_entityaccessrules TEXT DEFAULT NULL,
    p_actionpolicyrules_clear boolean DEFAULT false,
    p_actionpolicyrules TEXT DEFAULT NULL,
    p_instructionsoverride_clear boolean DEFAULT false,
    p_instructionsoverride TEXT DEFAULT NULL,
    p_homeconversationid_clear boolean DEFAULT false,
    p_homeconversationid UUID DEFAULT NULL,
    p_autoapplyowntasksuggestions BOOLEAN DEFAULT NULL,
    p_autoapplyconfidencethreshold_clear boolean DEFAULT false,
    p_autoapplyconfidencethreshold decimal(5, 4) DEFAULT NULL,
    p_autoapplyallowedchangetypes_clear boolean DEFAULT false,
    p_autoapplyallowedchangetypes TEXT DEFAULT NULL,
    p_monitorownmailbox BOOLEAN DEFAULT NULL,
    p_monitoragentmailbox BOOLEAN DEFAULT NULL,
    p_settings_clear boolean DEFAULT false,
    p_settings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIAgentUserPolicies" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIAgentUserPolicy"
        (
            "ID",
            "AgentID",
                "UserID",
                "DisplayNameOverride",
                "PreferredPersonaID",
                "Status",
                "OnboardingStatus",
                "OnboardedAt",
                "CoordinationMode",
                "DefaultDataAccessMode",
                "EmailChannelMode",
                "PhoneChannelMode",
                "MessagingChannelMode",
                "CalendarChannelMode",
                "AllowInterAgentCoordination",
                "RequireApprovalForExternalComms",
                "RequireApprovalForFinancials",
                "RequireApprovalForDestructiveActions",
                "AutoApproveAmountThreshold",
                "EntityAccessRules",
                "ActionPolicyRules",
                "InstructionsOverride",
                "HomeConversationID",
                "AutoApplyOwnTaskSuggestions",
                "AutoApplyConfidenceThreshold",
                "AutoApplyAllowedChangeTypes",
                "MonitorOwnMailbox",
                "MonitorAgentMailbox",
                "Settings"
        )
    VALUES
        (
            v_new_id,
            p_agentid,
                p_userid,
                CASE WHEN p_displaynameoverride_clear = true THEN NULL ELSE COALESCE(p_displaynameoverride, NULL) END,
                CASE WHEN p_preferredpersonaid_clear = true THEN NULL ELSE COALESCE(p_preferredpersonaid, NULL) END,
                COALESCE(p_status, 'Active'),
                COALESCE(p_onboardingstatus, 'NotStarted'),
                CASE WHEN p_onboardedat_clear = true THEN NULL ELSE COALESCE(p_onboardedat, NULL) END,
                COALESCE(p_coordinationmode, 'Autonomous'),
                COALESCE(p_defaultdataaccessmode, 'UserCeiling'),
                COALESCE(p_emailchannelmode, 'DraftOnly'),
                COALESCE(p_phonechannelmode, 'Disabled'),
                COALESCE(p_messagingchannelmode, 'Enabled'),
                COALESCE(p_calendarchannelmode, 'ProposeWithApproval'),
                COALESCE(p_allowinteragentcoordination, TRUE),
                COALESCE(p_requireapprovalforexternalcomms, TRUE),
                COALESCE(p_requireapprovalforfinancials, TRUE),
                COALESCE(p_requireapprovalfordestructiveactions, TRUE),
                CASE WHEN p_autoapproveamountthreshold_clear = true THEN NULL ELSE COALESCE(p_autoapproveamountthreshold, NULL) END,
                CASE WHEN p_entityaccessrules_clear = true THEN NULL ELSE COALESCE(p_entityaccessrules, NULL) END,
                CASE WHEN p_actionpolicyrules_clear = true THEN NULL ELSE COALESCE(p_actionpolicyrules, NULL) END,
                CASE WHEN p_instructionsoverride_clear = true THEN NULL ELSE COALESCE(p_instructionsoverride, NULL) END,
                CASE WHEN p_homeconversationid_clear = true THEN NULL ELSE COALESCE(p_homeconversationid, NULL) END,
                COALESCE(p_autoapplyowntasksuggestions, FALSE),
                CASE WHEN p_autoapplyconfidencethreshold_clear = true THEN NULL ELSE COALESCE(p_autoapplyconfidencethreshold, NULL) END,
                CASE WHEN p_autoapplyallowedchangetypes_clear = true THEN NULL ELSE COALESCE(p_autoapplyallowedchangetypes, NULL) END,
                COALESCE(p_monitorownmailbox, FALSE),
                COALESCE(p_monitoragentmailbox, FALSE),
                CASE WHEN p_settings_clear = true THEN NULL ELSE COALESCE(p_settings, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgentUserPolicies"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
REVOKE EXECUTE ON FUNCTION "__mj"."spCreateAIAgentUserPolicy" FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "__mj"."spCreateAIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgentUserPolicy" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent User Policies
-- Item: spUpdateAIAgentUserPolicy
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIAgentUserPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIAgentUserPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIAgentUserPolicy"(
    p_id UUID,
    p_agentid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_displaynameoverride_clear boolean DEFAULT false,
    p_displaynameoverride varchar(100) DEFAULT NULL,
    p_preferredpersonaid_clear boolean DEFAULT false,
    p_preferredpersonaid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_onboardingstatus varchar(20) DEFAULT NULL,
    p_onboardedat_clear boolean DEFAULT false,
    p_onboardedat TIMESTAMPTZ DEFAULT NULL,
    p_coordinationmode varchar(20) DEFAULT NULL,
    p_defaultdataaccessmode varchar(20) DEFAULT NULL,
    p_emailchannelmode varchar(20) DEFAULT NULL,
    p_phonechannelmode varchar(20) DEFAULT NULL,
    p_messagingchannelmode varchar(20) DEFAULT NULL,
    p_calendarchannelmode varchar(30) DEFAULT NULL,
    p_allowinteragentcoordination BOOLEAN DEFAULT NULL,
    p_requireapprovalforexternalcomms BOOLEAN DEFAULT NULL,
    p_requireapprovalforfinancials BOOLEAN DEFAULT NULL,
    p_requireapprovalfordestructiveactions BOOLEAN DEFAULT NULL,
    p_autoapproveamountthreshold_clear boolean DEFAULT false,
    p_autoapproveamountthreshold decimal(18, 2) DEFAULT NULL,
    p_entityaccessrules_clear boolean DEFAULT false,
    p_entityaccessrules TEXT DEFAULT NULL,
    p_actionpolicyrules_clear boolean DEFAULT false,
    p_actionpolicyrules TEXT DEFAULT NULL,
    p_instructionsoverride_clear boolean DEFAULT false,
    p_instructionsoverride TEXT DEFAULT NULL,
    p_homeconversationid_clear boolean DEFAULT false,
    p_homeconversationid UUID DEFAULT NULL,
    p_autoapplyowntasksuggestions BOOLEAN DEFAULT NULL,
    p_autoapplyconfidencethreshold_clear boolean DEFAULT false,
    p_autoapplyconfidencethreshold decimal(5, 4) DEFAULT NULL,
    p_autoapplyallowedchangetypes_clear boolean DEFAULT false,
    p_autoapplyallowedchangetypes TEXT DEFAULT NULL,
    p_monitorownmailbox BOOLEAN DEFAULT NULL,
    p_monitoragentmailbox BOOLEAN DEFAULT NULL,
    p_settings_clear boolean DEFAULT false,
    p_settings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIAgentUserPolicies" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIAgentUserPolicy"
    SET
        "AgentID" = COALESCE(p_agentid, "AgentID"),
        "UserID" = COALESCE(p_userid, "UserID"),
        "DisplayNameOverride" = CASE WHEN p_displaynameoverride_clear = true THEN NULL ELSE COALESCE(p_displaynameoverride, "DisplayNameOverride") END,
        "PreferredPersonaID" = CASE WHEN p_preferredpersonaid_clear = true THEN NULL ELSE COALESCE(p_preferredpersonaid, "PreferredPersonaID") END,
        "Status" = COALESCE(p_status, "Status"),
        "OnboardingStatus" = COALESCE(p_onboardingstatus, "OnboardingStatus"),
        "OnboardedAt" = CASE WHEN p_onboardedat_clear = true THEN NULL ELSE COALESCE(p_onboardedat, "OnboardedAt") END,
        "CoordinationMode" = COALESCE(p_coordinationmode, "CoordinationMode"),
        "DefaultDataAccessMode" = COALESCE(p_defaultdataaccessmode, "DefaultDataAccessMode"),
        "EmailChannelMode" = COALESCE(p_emailchannelmode, "EmailChannelMode"),
        "PhoneChannelMode" = COALESCE(p_phonechannelmode, "PhoneChannelMode"),
        "MessagingChannelMode" = COALESCE(p_messagingchannelmode, "MessagingChannelMode"),
        "CalendarChannelMode" = COALESCE(p_calendarchannelmode, "CalendarChannelMode"),
        "AllowInterAgentCoordination" = COALESCE(p_allowinteragentcoordination, "AllowInterAgentCoordination"),
        "RequireApprovalForExternalComms" = COALESCE(p_requireapprovalforexternalcomms, "RequireApprovalForExternalComms"),
        "RequireApprovalForFinancials" = COALESCE(p_requireapprovalforfinancials, "RequireApprovalForFinancials"),
        "RequireApprovalForDestructiveActions" = COALESCE(p_requireapprovalfordestructiveactions, "RequireApprovalForDestructiveActions"),
        "AutoApproveAmountThreshold" = CASE WHEN p_autoapproveamountthreshold_clear = true THEN NULL ELSE COALESCE(p_autoapproveamountthreshold, "AutoApproveAmountThreshold") END,
        "EntityAccessRules" = CASE WHEN p_entityaccessrules_clear = true THEN NULL ELSE COALESCE(p_entityaccessrules, "EntityAccessRules") END,
        "ActionPolicyRules" = CASE WHEN p_actionpolicyrules_clear = true THEN NULL ELSE COALESCE(p_actionpolicyrules, "ActionPolicyRules") END,
        "InstructionsOverride" = CASE WHEN p_instructionsoverride_clear = true THEN NULL ELSE COALESCE(p_instructionsoverride, "InstructionsOverride") END,
        "HomeConversationID" = CASE WHEN p_homeconversationid_clear = true THEN NULL ELSE COALESCE(p_homeconversationid, "HomeConversationID") END,
        "AutoApplyOwnTaskSuggestions" = COALESCE(p_autoapplyowntasksuggestions, "AutoApplyOwnTaskSuggestions"),
        "AutoApplyConfidenceThreshold" = CASE WHEN p_autoapplyconfidencethreshold_clear = true THEN NULL ELSE COALESCE(p_autoapplyconfidencethreshold, "AutoApplyConfidenceThreshold") END,
        "AutoApplyAllowedChangeTypes" = CASE WHEN p_autoapplyallowedchangetypes_clear = true THEN NULL ELSE COALESCE(p_autoapplyallowedchangetypes, "AutoApplyAllowedChangeTypes") END,
        "MonitorOwnMailbox" = COALESCE(p_monitorownmailbox, "MonitorOwnMailbox"),
        "MonitorAgentMailbox" = COALESCE(p_monitoragentmailbox, "MonitorAgentMailbox"),
        "Settings" = CASE WHEN p_settings_clear = true THEN NULL ELSE COALESCE(p_settings, "Settings") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgentUserPolicies"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
REVOKE EXECUTE ON FUNCTION "__mj"."spUpdateAIAgentUserPolicy" FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "__mj"."spUpdateAIAgentUserPolicy" FROM "cdp_Developer", "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgentUserPolicy" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentUserPolicy table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_agent_user_policy"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_agent_user_policy" ON "__mj"."AIAgentUserPolicy";

CREATE TRIGGER "trg_update_ai_agent_user_policy"
BEFORE UPDATE ON "__mj"."AIAgentUserPolicy"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_agent_user_policy"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent User Policies
-- Item: spDeleteAIAgentUserPolicy
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIAgentUserPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIAgentUserPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIAgentUserPolicy"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIAgentUserPolicy"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
REVOKE EXECUTE ON FUNCTION "__mj"."spDeleteAIAgentUserPolicy" FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION "__mj"."spDeleteAIAgentUserPolicy" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
