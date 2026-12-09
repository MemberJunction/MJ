-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612082201__v6.3.x__ScheduledJob_AlertChannel.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."ScheduledJob"
ADD COLUMN "AlertChannel" VARCHAR(255) NULL /* Lets a scheduled job name the chat channel that gets its failed and timed-out runs. */ /* The value names the chat app, then the channel, for example 'teams:19:abc@thread.tacv2'. */ /* When it is empty, the chat app uses its default alert channel. */;

COMMENT ON COLUMN __mj."ScheduledJob"."AlertChannel" IS 'Chat channel that gets the failed and timed-out runs of this job. The value names the chat app, then the channel, for example teams:19:abc@thread.tacv2. When empty, the chat app uses its default alert channel.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b99360c7-2870-467c-bc30-7995bc0807ef' OR ("EntityID" = 'F48D2E6C-61C8-46B8-A617-C8228601EB3C' AND "Name" = 'AlertChannel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b99360c7-2870-467c-bc30-7995bc0807ef', 'F48D2E6C-61C8-46B8-A617-C8228601EB3C' /* Entity: MJ: Scheduled Jobs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F48D2E6C-61C8-46B8-A617-C8228601EB3C'), 'AlertChannel', 'Alert Channel', 'Chat channel that gets the failed and timed-out runs of this job. The value names the chat app, then the channel, for example teams:19:abc@thread.tacv2. When empty, the chat app uses its default alert channel.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* Set categories for 1 fields */ /* UPDATE Entity Field Category Info MJ: Scheduled Jobs.AlertChannel */
UPDATE __mj."EntityField" SET "Category" = 'Notification Settings', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B99360C7-2870-467C-BC30-7995BC0807EF';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduled Jobs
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
          AND t.relname = 'ScheduledJob'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'JobTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduled_job_job_type_id"
            ON "__mj"."ScheduledJob" ("JobTypeID");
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
          AND t.relname = 'ScheduledJob'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduled_job_owner_user_id"
            ON "__mj"."ScheduledJob" ("OwnerUserID");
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
          AND t.relname = 'ScheduledJob'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'NotifyUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduled_job_notify_user_id"
            ON "__mj"."ScheduledJob" ("NotifyUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduled Jobs
-- Item: vwScheduledJobs
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduled Jobs
-----               SCHEMA:      __mj
-----               BASE TABLE:  ScheduledJob
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwScheduledJobs"
AS
SELECT
    s.*,
    MJScheduledJobType_JobTypeID."Name" AS "JobType",
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJUser_NotifyUserID."Name" AS "NotifyUser"
FROM
    "__mj"."ScheduledJob" AS s
LEFT OUTER JOIN
    "__mj"."ScheduledJobType" AS MJScheduledJobType_JobTypeID
  ON
    "s"."JobTypeID" = MJScheduledJobType_JobTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "s"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_NotifyUserID
  ON
    "s"."NotifyUserID" = MJUser_NotifyUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwScheduledJobs'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwScheduledJobs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwScheduledJobs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwScheduledJobs');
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
        AND tc.relname = 'vwScheduledJobs'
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
                           AND tc.relname = 'vwScheduledJobs'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwScheduledJobs" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwScheduledJobs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwScheduledJobs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwScheduledJobs');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobs" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobs" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobs" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobs" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwScheduledJobs" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwScheduledJobs" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwScheduledJobs" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ScheduledJob" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwScheduledJobs'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ScheduledJob" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwScheduledJobsActive"') IS NOT NULL THEN
    EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsActive" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsActive" FROM "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsActive" FROM "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsActive" FROM "cdp_Integration"'';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsActive" TO "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsActive" TO "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsActive" TO "cdp_Integration"'';
    END IF;
END $$;';
  END IF;
END
$if_view_exists$;

DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwScheduledJobsDueNow"') IS NOT NULL THEN
    EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsDueNow" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsDueNow" FROM "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsDueNow" FROM "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwScheduledJobsDueNow" FROM "cdp_Integration"'';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsDueNow" TO "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsDueNow" TO "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwScheduledJobsDueNow" TO "cdp_Integration"'';
    END IF;
END $$;';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwScheduledJobsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwScheduledJobsActive'', ''vwScheduledJobs'');';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwScheduledJobsDueNow"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwScheduledJobsDueNow'', ''vwScheduledJobsActive'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduled Jobs
-- Item: spCreateScheduledJob
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ScheduledJob
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateScheduledJob'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateScheduledJob"(
    p_id UUID DEFAULT NULL,
    p_jobtypeid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_cronexpression varchar(120) DEFAULT NULL,
    p_timezone varchar(64) DEFAULT NULL,
    p_startat_clear boolean DEFAULT false,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat_clear boolean DEFAULT false,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_lastrunat_clear boolean DEFAULT false,
    p_lastrunat TIMESTAMPTZ DEFAULT NULL,
    p_nextrunat_clear boolean DEFAULT false,
    p_nextrunat TIMESTAMPTZ DEFAULT NULL,
    p_runcount int DEFAULT NULL,
    p_successcount int DEFAULT NULL,
    p_failurecount int DEFAULT NULL,
    p_notifyonsuccess BOOLEAN DEFAULT NULL,
    p_notifyonfailure BOOLEAN DEFAULT NULL,
    p_notifyuserid_clear boolean DEFAULT false,
    p_notifyuserid UUID DEFAULT NULL,
    p_notifyviaemail BOOLEAN DEFAULT NULL,
    p_notifyviainapp BOOLEAN DEFAULT NULL,
    p_locktoken_clear boolean DEFAULT false,
    p_locktoken UUID DEFAULT NULL,
    p_lockedat_clear boolean DEFAULT false,
    p_lockedat TIMESTAMPTZ DEFAULT NULL,
    p_lockedbyinstance_clear boolean DEFAULT false,
    p_lockedbyinstance varchar(255) DEFAULT NULL,
    p_expectedcompletionat_clear boolean DEFAULT false,
    p_expectedcompletionat TIMESTAMPTZ DEFAULT NULL,
    p_concurrencymode varchar(20) DEFAULT NULL,
    p_runimmediatelyifneverrun BOOLEAN DEFAULT NULL,
    p_maxruntimeminutes_clear boolean DEFAULT false,
    p_maxruntimeminutes int DEFAULT NULL,
    p_missedrunpolicy varchar(20) DEFAULT NULL,
    p_alertchannel_clear boolean DEFAULT false,
    p_alertchannel varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwScheduledJobs" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ScheduledJob"
        (
            "ID",
            "JobTypeID",
                "Name",
                "Description",
                "CronExpression",
                "Timezone",
                "StartAt",
                "EndAt",
                "Status",
                "Configuration",
                "OwnerUserID",
                "LastRunAt",
                "NextRunAt",
                "RunCount",
                "SuccessCount",
                "FailureCount",
                "NotifyOnSuccess",
                "NotifyOnFailure",
                "NotifyUserID",
                "NotifyViaEmail",
                "NotifyViaInApp",
                "LockToken",
                "LockedAt",
                "LockedByInstance",
                "ExpectedCompletionAt",
                "ConcurrencyMode",
                "RunImmediatelyIfNeverRun",
                "MaxRuntimeMinutes",
                "MissedRunPolicy",
                "AlertChannel"
        )
    VALUES
        (
            v_new_id,
            p_jobtypeid,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_cronexpression,
                COALESCE(p_timezone, 'UTC'),
                CASE WHEN p_startat_clear = true THEN NULL ELSE COALESCE(p_startat, NULL) END,
                CASE WHEN p_endat_clear = true THEN NULL ELSE COALESCE(p_endat, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, NULL) END,
                CASE WHEN p_lastrunat_clear = true THEN NULL ELSE COALESCE(p_lastrunat, NULL) END,
                CASE WHEN p_nextrunat_clear = true THEN NULL ELSE COALESCE(p_nextrunat, NULL) END,
                COALESCE(p_runcount, 0),
                COALESCE(p_successcount, 0),
                COALESCE(p_failurecount, 0),
                COALESCE(p_notifyonsuccess, FALSE),
                COALESCE(p_notifyonfailure, TRUE),
                CASE WHEN p_notifyuserid_clear = true THEN NULL ELSE COALESCE(p_notifyuserid, NULL) END,
                COALESCE(p_notifyviaemail, FALSE),
                COALESCE(p_notifyviainapp, TRUE),
                CASE WHEN p_locktoken_clear = true THEN NULL ELSE COALESCE(p_locktoken, NULL) END,
                CASE WHEN p_lockedat_clear = true THEN NULL ELSE COALESCE(p_lockedat, NULL) END,
                CASE WHEN p_lockedbyinstance_clear = true THEN NULL ELSE COALESCE(p_lockedbyinstance, NULL) END,
                CASE WHEN p_expectedcompletionat_clear = true THEN NULL ELSE COALESCE(p_expectedcompletionat, NULL) END,
                COALESCE(p_concurrencymode, 'Skip'),
                COALESCE(p_runimmediatelyifneverrun, FALSE),
                CASE WHEN p_maxruntimeminutes_clear = true THEN NULL ELSE COALESCE(p_maxruntimeminutes, NULL) END,
                COALESCE(p_missedrunpolicy, 'RunOnce'),
                CASE WHEN p_alertchannel_clear = true THEN NULL ELSE COALESCE(p_alertchannel, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwScheduledJobs"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateScheduledJob'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ScheduledJob" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ScheduledJob" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduled Jobs
-- Item: spUpdateScheduledJob
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ScheduledJob
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateScheduledJob'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateScheduledJob"(
    p_id UUID,
    p_jobtypeid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_cronexpression varchar(120) DEFAULT NULL,
    p_timezone varchar(64) DEFAULT NULL,
    p_startat_clear boolean DEFAULT false,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat_clear boolean DEFAULT false,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_lastrunat_clear boolean DEFAULT false,
    p_lastrunat TIMESTAMPTZ DEFAULT NULL,
    p_nextrunat_clear boolean DEFAULT false,
    p_nextrunat TIMESTAMPTZ DEFAULT NULL,
    p_runcount int DEFAULT NULL,
    p_successcount int DEFAULT NULL,
    p_failurecount int DEFAULT NULL,
    p_notifyonsuccess BOOLEAN DEFAULT NULL,
    p_notifyonfailure BOOLEAN DEFAULT NULL,
    p_notifyuserid_clear boolean DEFAULT false,
    p_notifyuserid UUID DEFAULT NULL,
    p_notifyviaemail BOOLEAN DEFAULT NULL,
    p_notifyviainapp BOOLEAN DEFAULT NULL,
    p_locktoken_clear boolean DEFAULT false,
    p_locktoken UUID DEFAULT NULL,
    p_lockedat_clear boolean DEFAULT false,
    p_lockedat TIMESTAMPTZ DEFAULT NULL,
    p_lockedbyinstance_clear boolean DEFAULT false,
    p_lockedbyinstance varchar(255) DEFAULT NULL,
    p_expectedcompletionat_clear boolean DEFAULT false,
    p_expectedcompletionat TIMESTAMPTZ DEFAULT NULL,
    p_concurrencymode varchar(20) DEFAULT NULL,
    p_runimmediatelyifneverrun BOOLEAN DEFAULT NULL,
    p_maxruntimeminutes_clear boolean DEFAULT false,
    p_maxruntimeminutes int DEFAULT NULL,
    p_missedrunpolicy varchar(20) DEFAULT NULL,
    p_alertchannel_clear boolean DEFAULT false,
    p_alertchannel varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwScheduledJobs" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ScheduledJob"
    SET
        "JobTypeID" = COALESCE(p_jobtypeid, "JobTypeID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "CronExpression" = COALESCE(p_cronexpression, "CronExpression"),
        "Timezone" = COALESCE(p_timezone, "Timezone"),
        "StartAt" = CASE WHEN p_startat_clear = true THEN NULL ELSE COALESCE(p_startat, "StartAt") END,
        "EndAt" = CASE WHEN p_endat_clear = true THEN NULL ELSE COALESCE(p_endat, "EndAt") END,
        "Status" = COALESCE(p_status, "Status"),
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "OwnerUserID" = CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, "OwnerUserID") END,
        "LastRunAt" = CASE WHEN p_lastrunat_clear = true THEN NULL ELSE COALESCE(p_lastrunat, "LastRunAt") END,
        "NextRunAt" = CASE WHEN p_nextrunat_clear = true THEN NULL ELSE COALESCE(p_nextrunat, "NextRunAt") END,
        "RunCount" = COALESCE(p_runcount, "RunCount"),
        "SuccessCount" = COALESCE(p_successcount, "SuccessCount"),
        "FailureCount" = COALESCE(p_failurecount, "FailureCount"),
        "NotifyOnSuccess" = COALESCE(p_notifyonsuccess, "NotifyOnSuccess"),
        "NotifyOnFailure" = COALESCE(p_notifyonfailure, "NotifyOnFailure"),
        "NotifyUserID" = CASE WHEN p_notifyuserid_clear = true THEN NULL ELSE COALESCE(p_notifyuserid, "NotifyUserID") END,
        "NotifyViaEmail" = COALESCE(p_notifyviaemail, "NotifyViaEmail"),
        "NotifyViaInApp" = COALESCE(p_notifyviainapp, "NotifyViaInApp"),
        "LockToken" = CASE WHEN p_locktoken_clear = true THEN NULL ELSE COALESCE(p_locktoken, "LockToken") END,
        "LockedAt" = CASE WHEN p_lockedat_clear = true THEN NULL ELSE COALESCE(p_lockedat, "LockedAt") END,
        "LockedByInstance" = CASE WHEN p_lockedbyinstance_clear = true THEN NULL ELSE COALESCE(p_lockedbyinstance, "LockedByInstance") END,
        "ExpectedCompletionAt" = CASE WHEN p_expectedcompletionat_clear = true THEN NULL ELSE COALESCE(p_expectedcompletionat, "ExpectedCompletionAt") END,
        "ConcurrencyMode" = COALESCE(p_concurrencymode, "ConcurrencyMode"),
        "RunImmediatelyIfNeverRun" = COALESCE(p_runimmediatelyifneverrun, "RunImmediatelyIfNeverRun"),
        "MaxRuntimeMinutes" = CASE WHEN p_maxruntimeminutes_clear = true THEN NULL ELSE COALESCE(p_maxruntimeminutes, "MaxRuntimeMinutes") END,
        "MissedRunPolicy" = COALESCE(p_missedrunpolicy, "MissedRunPolicy"),
        "AlertChannel" = CASE WHEN p_alertchannel_clear = true THEN NULL ELSE COALESCE(p_alertchannel, "AlertChannel") END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwScheduledJobs"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateScheduledJob'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ScheduledJob" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ScheduledJob" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "JobTypeID", "Name", "Description", "CronExpression", "Timezone", "StartAt", "EndAt", "Status", "Configuration", "OwnerUserID", "LastRunAt", "NextRunAt", "RunCount", "SuccessCount", "FailureCount", "NotifyOnSuccess", "NotifyOnFailure", "NotifyUserID", "NotifyViaEmail", "NotifyViaInApp", "LockToken", "LockedAt", "LockedByInstance", "ExpectedCompletionAt", "ConcurrencyMode", "RunImmediatelyIfNeverRun", "MaxRuntimeMinutes", "MissedRunPolicy", "AlertChannel") ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "JobTypeID", "Name", "Description", "CronExpression", "Timezone", "StartAt", "EndAt", "Status", "Configuration", "OwnerUserID", "LastRunAt", "NextRunAt", "RunCount", "SuccessCount", "FailureCount", "NotifyOnSuccess", "NotifyOnFailure", "NotifyUserID", "NotifyViaEmail", "NotifyViaInApp", "LockToken", "LockedAt", "LockedByInstance", "ExpectedCompletionAt", "ConcurrencyMode", "RunImmediatelyIfNeverRun", "MaxRuntimeMinutes", "MissedRunPolicy", "AlertChannel") ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ScheduledJob table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_scheduled_job"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_scheduled_job" ON "__mj"."ScheduledJob";

CREATE TRIGGER "trg_update_scheduled_job"
BEFORE UPDATE ON "__mj"."ScheduledJob"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_scheduled_job"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduled Jobs
-- Item: spDeleteScheduledJob
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ScheduledJob
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteScheduledJob'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteScheduledJob"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ScheduledJob"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteScheduledJob'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ScheduledJob" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ScheduledJob" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ScheduledJob" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ScheduledJob" TO "cdp_Integration"';
    END IF;
END $$;
