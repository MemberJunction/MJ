-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612091045__v6.3.x__Notetaker_Live_Call_Agent.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- Temporarily disable FORCE ROW LEVEL SECURITY on NotetakerSession and AIAgentSession
-- for the duration of this migration so non-superuser managed-host owners (without BYPASSRLS)
-- can run ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY cleanly; restored at end of file.
DROP TABLE IF EXISTS _mj_notetaker_live_agent_1045_forced_rls;
CREATE TEMP TABLE _mj_notetaker_live_agent_1045_forced_rls (tbl regclass PRIMARY KEY);
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS tbl
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj'
      AND c.relkind = 'r'
      AND c.relname IN ('NotetakerSession', 'AIAgentSession')
      AND c.relforcerowsecurity = true
  LOOP
    INSERT INTO _mj_notetaker_live_agent_1045_forced_rls (tbl) VALUES (r.tbl);
    EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;

ALTER TABLE __mj."NotetakerSession"
  ADD COLUMN "LiveAgentSessionID" UUID NULL,
  ADD CONSTRAINT "FK_NotetakerSession_LiveAgentSession" FOREIGN KEY ("LiveAgentSessionID") REFERENCES __mj."AIAgentSession" (
    "ID"
  )
 /* Live Call Agent in the Notetaker (Phase 4): */ /* Adds nullable FK column LiveAgentSessionID on NotetakerSession referencing AIAgentSession(ID) */ /* so Notetaker sessions durably link to their silent read-only Live Call Agent session for */ /* post-call card retrieval and audit provenance. Strictly additive per PUBLISH_NO_BREAK_POLICY. */;

CREATE INDEX "IDX_NotetakerSession_LiveAgentSessionID" ON __mj."NotetakerSession"("LiveAgentSessionID")
WHERE
  NOT "LiveAgentSessionID" IS NULL;

COMMENT ON COLUMN __mj."NotetakerSession"."LiveAgentSessionID" IS 'Optional reference to the silent read-only Live Call Agent session (AIAgentSession) attached to this Notetaker capture session for live cards and post-call note citations.';

DO $$
DECLARE
  v_notetaker_entity_id UUID;
  v_ai_agent_session_entity_id UUID;
BEGIN
  SELECT "ID" INTO v_notetaker_entity_id
  FROM __mj."Entity"
  WHERE "SchemaName" = '__mj' AND "BaseTable" = 'NotetakerSession';

  SELECT "ID" INTO v_ai_agent_session_entity_id
  FROM __mj."Entity"
  WHERE "SchemaName" = '__mj' AND "BaseTable" = 'AIAgentSession';

  IF v_notetaker_entity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = '11a520d2-2bae-457a-9825-32a842cd144b'
       OR ("EntityID" = v_notetaker_entity_id AND "Name" = 'LiveAgentSessionID')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      '11a520d2-2bae-457a-9825-32a842cd144b',
      v_notetaker_entity_id,
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = v_notetaker_entity_id),
      'LiveAgentSessionID',
      'Live Agent Session ID',
      'Optional reference to the silent read-only Live Call Agent session (AIAgentSession) attached to this Notetaker capture session for live cards and post-call note citations.',
      'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE,
      v_ai_agent_session_entity_id, 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;

  IF v_notetaker_entity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM __mj."EntityIndex"
    WHERE "EntityID" = v_notetaker_entity_id AND "Name" = 'IDX_NotetakerSession_LiveAgentSessionID'
  ) THEN
    INSERT INTO __mj."EntityIndex" (
      "ID", "EntityID", "Name", "IndexType", "NativeType",
      "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition",
      "HasExpressions", "Source", "Status", "Description"
    ) VALUES (
      'dbda55c2-b41a-473f-affe-2d22ec27df86',
      v_notetaker_entity_id,
      'IDX_NotetakerSession_LiveAgentSessionID',
      'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE,
      '([LiveAgentSessionID] IS NOT NULL)', FALSE, 'Database', 'Active', NULL
    );
  END IF;

  IF v_notetaker_entity_id IS NOT NULL THEN
    INSERT INTO __mj."EntityIndexField" (
      "ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection"
    )
    SELECT
      '6ccadaf2-dca9-4dd7-a4c6-239ad60a9bc7',
      "ei"."ID",
      "ef"."ID",
      NULL, 1, 'Key', 'ASC'
    FROM __mj."EntityIndex" AS "ei"
    INNER JOIN __mj."EntityField" AS "ef"
      ON "ef"."EntityID" = v_notetaker_entity_id AND "ef"."Name" = 'LiveAgentSessionID'
    WHERE "ei"."EntityID" = v_notetaker_entity_id
      AND "ei"."Name" = 'IDX_NotetakerSession_LiveAgentSessionID'
      AND "ei"."Status" = 'Active'
      AND NOT EXISTS (
        SELECT 1 FROM __mj."EntityIndexField" AS "existingField"
        WHERE "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
      );
  END IF;

  IF v_notetaker_entity_id IS NOT NULL AND v_ai_agent_session_entity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM __mj."EntityRelationship"
    WHERE "ID" = 'b688485a-4643-4c80-80a9-75d87dac12ea'
       OR ("EntityID" = v_ai_agent_session_entity_id AND "RelatedEntityID" = v_notetaker_entity_id AND "RelatedEntityJoinField" = 'LiveAgentSessionID')
  ) THEN
    INSERT INTO __mj."EntityRelationship" (
      "ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField",
      "Type", "BundleInAPI", "DisplayInForm", "Sequence",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      'b688485a-4643-4c80-80a9-75d87dac12ea',
      v_ai_agent_session_entity_id,
      v_notetaker_entity_id,
      'LiveAgentSessionID',
      'One To Many', TRUE, TRUE, 9,
      NOW(), NOW()
    );
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Notetaker Sessions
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_owner_user_id"
            ON "__mj"."NotetakerSession" ("OwnerUserID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'NotetakerTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_notetaker_type_id"
            ON "__mj"."NotetakerSession" ("NotetakerTypeID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TemplateID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_template_id"
            ON "__mj"."NotetakerSession" ("TemplateID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HostEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_host_entity_id"
            ON "__mj"."NotetakerSession" ("HostEntityID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CalendarEventLinkID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_calendar_event_link_id"
            ON "__mj"."NotetakerSession" ("CalendarEventLinkID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TranscriptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_transcript_id"
            ON "__mj"."NotetakerSession" ("TranscriptID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AudioFileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_audio_file_id"
            ON "__mj"."NotetakerSession" ("AudioFileID");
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
          AND t.relname = 'NotetakerSession'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LiveAgentSessionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_notetaker_session_live_agent_session_id"
            ON "__mj"."NotetakerSession" ("LiveAgentSessionID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Notetaker Sessions
-- Item: vwNotetakerSessions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Notetaker Sessions
-----               SCHEMA:      __mj
-----               BASE TABLE:  NotetakerSession
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwNotetakerSessions"
AS
SELECT
    n.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJNotetakerType_NotetakerTypeID."Name" AS "NotetakerType",
    MJNotetakerTemplate_TemplateID."Name" AS "Template",
    MJEntity_HostEntityID."Name" AS "HostEntity",
    MJTranscript_TranscriptID."Title" AS "Transcript",
    MJFile_AudioFileID."Name" AS "AudioFile"
FROM
    "__mj"."NotetakerSession" AS n
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "n"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."NotetakerType" AS MJNotetakerType_NotetakerTypeID
  ON
    "n"."NotetakerTypeID" = MJNotetakerType_NotetakerTypeID."ID"
LEFT OUTER JOIN
    "__mj"."NotetakerTemplate" AS MJNotetakerTemplate_TemplateID
  ON
    "n"."TemplateID" = MJNotetakerTemplate_TemplateID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_HostEntityID
  ON
    "n"."HostEntityID" = MJEntity_HostEntityID."ID"
LEFT OUTER JOIN
    "__mj"."Transcript" AS MJTranscript_TranscriptID
  ON
    "n"."TranscriptID" = MJTranscript_TranscriptID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_AudioFileID
  ON
    "n"."AudioFileID" = MJFile_AudioFileID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwNotetakerSessions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwNotetakerSessions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwNotetakerSessions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwNotetakerSessions');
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
        AND tc.relname = 'vwNotetakerSessions'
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
                           AND tc.relname = 'vwNotetakerSessions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwNotetakerSessions" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwNotetakerSessions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwNotetakerSessions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwNotetakerSessions');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwNotetakerSessions" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwNotetakerSessions" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."NotetakerSession" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."NotetakerSession" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."NotetakerSession" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwNotetakerSessions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Notetaker Sessions
-- Item: spCreateNotetakerSession
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR NotetakerSession
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateNotetakerSession'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateNotetakerSession"(
    p_id UUID DEFAULT NULL,
    p_title_clear boolean DEFAULT false,
    p_title varchar(255) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_notetakertypeid UUID DEFAULT NULL,
    p_templateid_clear boolean DEFAULT false,
    p_templateid UUID DEFAULT NULL,
    p_capturesurface varchar(30) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_hostentityid_clear boolean DEFAULT false,
    p_hostentityid UUID DEFAULT NULL,
    p_hostrecordid_clear boolean DEFAULT false,
    p_hostrecordid varchar(450) DEFAULT NULL,
    p_calendareventlinkid_clear boolean DEFAULT false,
    p_calendareventlinkid UUID DEFAULT NULL,
    p_transcriptid_clear boolean DEFAULT false,
    p_transcriptid UUID DEFAULT NULL,
    p_scratchpadmarkdown_clear boolean DEFAULT false,
    p_scratchpadmarkdown TEXT DEFAULT NULL,
    p_scratchpadanchorsjson_clear boolean DEFAULT false,
    p_scratchpadanchorsjson TEXT DEFAULT NULL,
    p_disclosuremethod_clear boolean DEFAULT false,
    p_disclosuremethod varchar(40) DEFAULT NULL,
    p_disclosurenoticetext_clear boolean DEFAULT false,
    p_disclosurenoticetext TEXT DEFAULT NULL,
    p_disclosurepostedat_clear boolean DEFAULT false,
    p_disclosurepostedat TIMESTAMPTZ DEFAULT NULL,
    p_audioretentionpolicy varchar(30) DEFAULT NULL,
    p_audiofileid_clear boolean DEFAULT false,
    p_audiofileid UUID DEFAULT NULL,
    p_audiodeleteafterat_clear boolean DEFAULT false,
    p_audiodeleteafterat TIMESTAMPTZ DEFAULT NULL,
    p_shardspurgedat_clear boolean DEFAULT false,
    p_shardspurgedat TIMESTAMPTZ DEFAULT NULL,
    p_failedshardretentionuntil_clear boolean DEFAULT false,
    p_failedshardretentionuntil TIMESTAMPTZ DEFAULT NULL,
    p_visibilityscope varchar(30) DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_liveagentsessionid_clear boolean DEFAULT false,
    p_liveagentsessionid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwNotetakerSessions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."NotetakerSession"
        (
            "ID",
            "Title",
                "OwnerUserID",
                "NotetakerTypeID",
                "TemplateID",
                "CaptureSurface",
                "Status",
                "HostEntityID",
                "HostRecordID",
                "CalendarEventLinkID",
                "TranscriptID",
                "ScratchpadMarkdown",
                "ScratchpadAnchorsJSON",
                "DisclosureMethod",
                "DisclosureNoticeText",
                "DisclosurePostedAt",
                "AudioRetentionPolicy",
                "AudioFileID",
                "AudioDeleteAfterAt",
                "ShardsPurgedAt",
                "FailedShardRetentionUntil",
                "VisibilityScope",
                "StartedAt",
                "EndedAt",
                "DurationMs",
                "ConfigurationJSON",
                "ErrorMessage",
                "LiveAgentSessionID"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, NULL) END,
                p_owneruserid,
                p_notetakertypeid,
                CASE WHEN p_templateid_clear = true THEN NULL ELSE COALESCE(p_templateid, NULL) END,
                COALESCE(p_capturesurface, 'Desktop'),
                COALESCE(p_status, 'Preparing'),
                CASE WHEN p_hostentityid_clear = true THEN NULL ELSE COALESCE(p_hostentityid, NULL) END,
                CASE WHEN p_hostrecordid_clear = true THEN NULL ELSE COALESCE(p_hostrecordid, NULL) END,
                CASE WHEN p_calendareventlinkid_clear = true THEN NULL ELSE COALESCE(p_calendareventlinkid, NULL) END,
                CASE WHEN p_transcriptid_clear = true THEN NULL ELSE COALESCE(p_transcriptid, NULL) END,
                CASE WHEN p_scratchpadmarkdown_clear = true THEN NULL ELSE COALESCE(p_scratchpadmarkdown, NULL) END,
                CASE WHEN p_scratchpadanchorsjson_clear = true THEN NULL ELSE COALESCE(p_scratchpadanchorsjson, NULL) END,
                CASE WHEN p_disclosuremethod_clear = true THEN NULL ELSE COALESCE(p_disclosuremethod, NULL) END,
                CASE WHEN p_disclosurenoticetext_clear = true THEN NULL ELSE COALESCE(p_disclosurenoticetext, NULL) END,
                CASE WHEN p_disclosurepostedat_clear = true THEN NULL ELSE COALESCE(p_disclosurepostedat, NULL) END,
                COALESCE(p_audioretentionpolicy, 'Delete After Transcription'),
                CASE WHEN p_audiofileid_clear = true THEN NULL ELSE COALESCE(p_audiofileid, NULL) END,
                CASE WHEN p_audiodeleteafterat_clear = true THEN NULL ELSE COALESCE(p_audiodeleteafterat, NULL) END,
                CASE WHEN p_shardspurgedat_clear = true THEN NULL ELSE COALESCE(p_shardspurgedat, NULL) END,
                CASE WHEN p_failedshardretentionuntil_clear = true THEN NULL ELSE COALESCE(p_failedshardretentionuntil, NULL) END,
                COALESCE(p_visibilityscope, 'Private'),
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, NULL) END,
                CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, NULL) END,
                CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END,
                CASE WHEN p_liveagentsessionid_clear = true THEN NULL ELSE COALESCE(p_liveagentsessionid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwNotetakerSessions"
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
          AND p.proname = 'spCreateNotetakerSession'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."NotetakerSession" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."NotetakerSession" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."NotetakerSession" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateNotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Notetaker Sessions
-- Item: spUpdateNotetakerSession
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR NotetakerSession
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateNotetakerSession'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateNotetakerSession"(
    p_id UUID,
    p_title_clear boolean DEFAULT false,
    p_title varchar(255) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_notetakertypeid UUID DEFAULT NULL,
    p_templateid_clear boolean DEFAULT false,
    p_templateid UUID DEFAULT NULL,
    p_capturesurface varchar(30) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_hostentityid_clear boolean DEFAULT false,
    p_hostentityid UUID DEFAULT NULL,
    p_hostrecordid_clear boolean DEFAULT false,
    p_hostrecordid varchar(450) DEFAULT NULL,
    p_calendareventlinkid_clear boolean DEFAULT false,
    p_calendareventlinkid UUID DEFAULT NULL,
    p_transcriptid_clear boolean DEFAULT false,
    p_transcriptid UUID DEFAULT NULL,
    p_scratchpadmarkdown_clear boolean DEFAULT false,
    p_scratchpadmarkdown TEXT DEFAULT NULL,
    p_scratchpadanchorsjson_clear boolean DEFAULT false,
    p_scratchpadanchorsjson TEXT DEFAULT NULL,
    p_disclosuremethod_clear boolean DEFAULT false,
    p_disclosuremethod varchar(40) DEFAULT NULL,
    p_disclosurenoticetext_clear boolean DEFAULT false,
    p_disclosurenoticetext TEXT DEFAULT NULL,
    p_disclosurepostedat_clear boolean DEFAULT false,
    p_disclosurepostedat TIMESTAMPTZ DEFAULT NULL,
    p_audioretentionpolicy varchar(30) DEFAULT NULL,
    p_audiofileid_clear boolean DEFAULT false,
    p_audiofileid UUID DEFAULT NULL,
    p_audiodeleteafterat_clear boolean DEFAULT false,
    p_audiodeleteafterat TIMESTAMPTZ DEFAULT NULL,
    p_shardspurgedat_clear boolean DEFAULT false,
    p_shardspurgedat TIMESTAMPTZ DEFAULT NULL,
    p_failedshardretentionuntil_clear boolean DEFAULT false,
    p_failedshardretentionuntil TIMESTAMPTZ DEFAULT NULL,
    p_visibilityscope varchar(30) DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_liveagentsessionid_clear boolean DEFAULT false,
    p_liveagentsessionid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwNotetakerSessions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."NotetakerSession"
    SET
        "Title" = CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, "Title") END,
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "NotetakerTypeID" = COALESCE(p_notetakertypeid, "NotetakerTypeID"),
        "TemplateID" = CASE WHEN p_templateid_clear = true THEN NULL ELSE COALESCE(p_templateid, "TemplateID") END,
        "CaptureSurface" = COALESCE(p_capturesurface, "CaptureSurface"),
        "Status" = COALESCE(p_status, "Status"),
        "HostEntityID" = CASE WHEN p_hostentityid_clear = true THEN NULL ELSE COALESCE(p_hostentityid, "HostEntityID") END,
        "HostRecordID" = CASE WHEN p_hostrecordid_clear = true THEN NULL ELSE COALESCE(p_hostrecordid, "HostRecordID") END,
        "CalendarEventLinkID" = CASE WHEN p_calendareventlinkid_clear = true THEN NULL ELSE COALESCE(p_calendareventlinkid, "CalendarEventLinkID") END,
        "TranscriptID" = CASE WHEN p_transcriptid_clear = true THEN NULL ELSE COALESCE(p_transcriptid, "TranscriptID") END,
        "ScratchpadMarkdown" = CASE WHEN p_scratchpadmarkdown_clear = true THEN NULL ELSE COALESCE(p_scratchpadmarkdown, "ScratchpadMarkdown") END,
        "ScratchpadAnchorsJSON" = CASE WHEN p_scratchpadanchorsjson_clear = true THEN NULL ELSE COALESCE(p_scratchpadanchorsjson, "ScratchpadAnchorsJSON") END,
        "DisclosureMethod" = CASE WHEN p_disclosuremethod_clear = true THEN NULL ELSE COALESCE(p_disclosuremethod, "DisclosureMethod") END,
        "DisclosureNoticeText" = CASE WHEN p_disclosurenoticetext_clear = true THEN NULL ELSE COALESCE(p_disclosurenoticetext, "DisclosureNoticeText") END,
        "DisclosurePostedAt" = CASE WHEN p_disclosurepostedat_clear = true THEN NULL ELSE COALESCE(p_disclosurepostedat, "DisclosurePostedAt") END,
        "AudioRetentionPolicy" = COALESCE(p_audioretentionpolicy, "AudioRetentionPolicy"),
        "AudioFileID" = CASE WHEN p_audiofileid_clear = true THEN NULL ELSE COALESCE(p_audiofileid, "AudioFileID") END,
        "AudioDeleteAfterAt" = CASE WHEN p_audiodeleteafterat_clear = true THEN NULL ELSE COALESCE(p_audiodeleteafterat, "AudioDeleteAfterAt") END,
        "ShardsPurgedAt" = CASE WHEN p_shardspurgedat_clear = true THEN NULL ELSE COALESCE(p_shardspurgedat, "ShardsPurgedAt") END,
        "FailedShardRetentionUntil" = CASE WHEN p_failedshardretentionuntil_clear = true THEN NULL ELSE COALESCE(p_failedshardretentionuntil, "FailedShardRetentionUntil") END,
        "VisibilityScope" = COALESCE(p_visibilityscope, "VisibilityScope"),
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "EndedAt" = CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, "EndedAt") END,
        "DurationMs" = CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, "DurationMs") END,
        "ConfigurationJSON" = CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, "ConfigurationJSON") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "LiveAgentSessionID" = CASE WHEN p_liveagentsessionid_clear = true THEN NULL ELSE COALESCE(p_liveagentsessionid, "LiveAgentSessionID") END,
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
    SELECT * FROM "__mj"."vwNotetakerSessions"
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
          AND p.proname = 'spUpdateNotetakerSession'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."NotetakerSession" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."NotetakerSession" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."NotetakerSession" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateNotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "Title", "OwnerUserID", "NotetakerTypeID", "TemplateID", "CaptureSurface", "Status", "HostEntityID", "HostRecordID", "CalendarEventLinkID", "TranscriptID", "ScratchpadMarkdown", "ScratchpadAnchorsJSON", "DisclosureMethod", "DisclosureNoticeText", "DisclosurePostedAt", "AudioRetentionPolicy", "AudioFileID", "AudioDeleteAfterAt", "ShardsPurgedAt", "FailedShardRetentionUntil", "VisibilityScope", "StartedAt", "EndedAt", "DurationMs", "ConfigurationJSON", "ErrorMessage", "LiveAgentSessionID") ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the NotetakerSession table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_notetaker_session"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_notetaker_session" ON "__mj"."NotetakerSession";

CREATE TRIGGER "trg_update_notetaker_session"
BEFORE UPDATE ON "__mj"."NotetakerSession"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_notetaker_session"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Notetaker Sessions
-- Item: spDeleteNotetakerSession
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR NotetakerSession
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteNotetakerSession'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteNotetakerSession"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."NotetakerSession"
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
          AND p.proname = 'spDeleteNotetakerSession'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."NotetakerSession" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."NotetakerSession" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."NotetakerSession" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteNotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."NotetakerSession" TO "cdp_UI"';
    END IF;
END $$;

-- Restore FORCE ROW LEVEL SECURITY on NotetakerSession / AIAgentSession if enabled prior to this migration.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT tbl FROM _mj_notetaker_live_agent_1045_forced_rls
  LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;
DROP TABLE IF EXISTS _mj_notetaker_live_agent_1045_forced_rls;
