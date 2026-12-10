-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from SQL Server using TypeScript conversion pipeline
-- ============================================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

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

-- Line-only metadata sync for lts/6.2: the metadata half of the #6671 backport (security fix in
-- conversation and artifact queries). The SQL of four built-in queries lives in
-- metadata/queries/SQL/*.sql (SQL Server) and *.pg.sql (PostgreSQL, stored as MJ: Query SQLs rows).
-- On next the new SQL reached databases through the release metadata sync (V202611180023), which
-- can't come to the line, and line hosts get metadata only through `mj migrate`. Without this file a
-- host would get the code but keep the old query SQL.
--
-- WHAT IT UPDATES (4 spUpdateQuery + 4 spUpdateQuerySQL calls, no creates or deletes). Each call
-- passes only SQL; the line's tolerant procedures keep every other column.
--   - 34D2D4D2 (MJ: Queries)    GetArtifactVersionsByID: SQL = get-artifact-versions-by-id.sql
--   - 3659BD9A (MJ: Query SQLs) GetArtifactVersionsByID: SQL = get-artifact-versions-by-id.pg.sql
--   - A1B2C3D4 (MJ: Queries)    GetConversationArtifactsForAgent: SQL = get-conversation-artifacts-for-agent.sql
--   - 2C658D35 (MJ: Query SQLs) GetConversationArtifactsForAgent: SQL = get-conversation-artifacts-for-agent.pg.sql
--   - EE272535 (MJ: Queries)    GetConversationArtifactsMap: SQL = get-conversation-artifacts-map.sql
--   - 18717A30 (MJ: Query SQLs) GetConversationArtifactsMap: SQL = get-conversation-artifacts-map.pg.sql
--   - 8F84DFB4 (MJ: Queries)    GetConversationComplete: SQL = get-conversation-complete.sql
--   - 893FA858 (MJ: Query SQLs) GetConversationComplete: SQL = get-conversation-complete.pg.sql
--
-- LINE-ONLY, NOT ON next. The SQL is next's #6671 version adapted to the line: no artifact delegate
-- columns (they don't exist on 6.2), and conversation sharing as the line has it (direct, role and
-- folder grants in MJ: Resource Permissions). It is the content of the metadata files above at this
-- commit. Re-running sets the same values. The version sits one minute after V202611161548 so that,
-- when a 6.2 database later moves to next, none of next's later migrations sort before an applied
-- version; next's own sync then replaces this SQL with next's.
-- Classified `metadata-migration` (§12): data only, no DDL.

-- Save spUpdateQuery (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- Get Artifact Versions By ID - Single optimized query
-- Returns all fields needed to construct InputArtifact records for agent context gathering.
-- Replaces a per-version loop that did two Load() calls (ArtifactVersion + Artifact) per row.
--
-- Parameters:
--   @versionIds: Array of ArtifactVersionIDs (rendered via sqlIn filter)

WITH ReadableCollections AS (
    SELECT c.ID, 0 AS Depth
    FROM [__mj].[vwCollections] c
    WHERE c.OwnerID = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM [__mj].[vwCollectionPermissions] cp
           WHERE cp.CollectionID = c.ID
             AND cp.UserID = {{ Context.UserID | sqlString }}
             AND (cp.CanRead = 1 OR cp.CanEdit = 1 OR cp.CanDelete = 1 OR cp.CanShare = 1)
       )

    UNION ALL

    SELECT child.ID, rc.Depth + 1 AS Depth
    FROM [__mj].[vwCollections] child
    INNER JOIN ReadableCollections rc ON child.ParentID = rc.ID
    WHERE rc.Depth < 15
),
ReadableArtifacts AS (
    SELECT a_root.ID
    FROM [__mj].[vwArtifacts] a_root
    WHERE (
          a_root.UserID = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwArtifactPermissions] ap
              WHERE ap.ArtifactID = a_root.ID
                AND ap.UserID = {{ Context.UserID | sqlString }}
                AND (ap.CanRead = 1 OR ap.CanEdit = 1 OR ap.CanDelete = 1 OR ap.CanShare = 1)
          )
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwCollectionArtifacts] ca
              INNER JOIN [__mj].[vwArtifactVersions] av_ca ON ca.ArtifactVersionID = av_ca.ID
              INNER JOIN ReadableCollections rc ON ca.CollectionID = rc.ID
              WHERE av_ca.ArtifactID = a_root.ID
          )
      )
)
SELECT
    av.ID as VersionID,
    av.ArtifactID as ArtifactID,
    av.VersionNumber as VersionNumber,
    av.Name as VersionName,
    av.Description as VersionDescription,
    av.ContentMode,
    av.FileID,
    av.Content,
    av.MimeType,
    av.ForceToolsOnly,

    a.Name as ArtifactName,
    a.Description as ArtifactDescription,
    a.Type as TypeName,

    at.ToolLibraryClass,
    at.DefaultDeliveryMode

FROM [__mj].[vwArtifactVersions] av
INNER JOIN [__mj].[vwArtifacts] a ON av.ArtifactID = a.ID
INNER JOIN [__mj].[vwArtifactTypes] at ON a.TypeID = at.ID

WHERE av.ID IN {{ versionIds | sqlIn }}
  AND EXISTS (
      SELECT 1
      FROM ReadableArtifacts ra
      WHERE ra.ID = a.ID
  )
ORDER BY av.__mj_CreatedAt ASC, av.VersionNumber ASC
';
  p_ID := '34D2D4D2-C727-4366-996F-3AAF87FC103E';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuery'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuery"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuery"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuerySQL (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- PostgreSQL variant: Get Artifact Versions By ID
-- Mirrors get-artifact-versions-by-id.sql for PG. Differences:
--   * `[__mj].[X]` → `__mj."X"` (schema brackets removed, view names quoted).
--   * Bare PascalCase column refs double-quoted to survive PG''s case-folding.

WITH RECURSIVE "ReadableCollections" AS (
    SELECT c."ID", 0 AS "Depth"
    FROM __mj."vwCollections" c
    WHERE c."OwnerID" = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM __mj."vwCollectionPermissions" cp
           WHERE cp."CollectionID" = c."ID"
             AND cp."UserID" = {{ Context.UserID | sqlString }}
             AND (cp."CanRead" = true OR cp."CanEdit" = true OR cp."CanDelete" = true OR cp."CanShare" = true)
       )

    UNION ALL

    SELECT child."ID", rc."Depth" + 1 AS "Depth"
    FROM __mj."vwCollections" child
    INNER JOIN "ReadableCollections" rc ON child."ParentID" = rc."ID"
    WHERE rc."Depth" < 15
),
"ReadableArtifacts" AS (
    SELECT a_root."ID"
    FROM __mj."vwArtifacts" a_root
    WHERE (
          a_root."UserID" = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM __mj."vwArtifactPermissions" ap
              WHERE ap."ArtifactID" = a_root."ID"
                AND ap."UserID" = {{ Context.UserID | sqlString }}
                AND (ap."CanRead" = true OR ap."CanEdit" = true OR ap."CanDelete" = true OR ap."CanShare" = true)
          )
          OR EXISTS (
              SELECT 1
              FROM __mj."vwCollectionArtifacts" ca
              INNER JOIN __mj."vwArtifactVersions" av_ca ON ca."ArtifactVersionID" = av_ca."ID"
              INNER JOIN "ReadableCollections" rc ON ca."CollectionID" = rc."ID"
              WHERE av_ca."ArtifactID" = a_root."ID"
          )
      )
)
SELECT
    av."ID" AS "VersionID",
    av."ArtifactID" AS "ArtifactID",
    av."VersionNumber" AS "VersionNumber",
    av."Name" AS "VersionName",
    av."Description" AS "VersionDescription",
    av."ContentMode",
    av."FileID",
    av."Content",
    av."MimeType",
    av."ForceToolsOnly",

    a."Name" AS "ArtifactName",
    a."Description" AS "ArtifactDescription",
    a."Type" AS "TypeName",

    at."ToolLibraryClass",
    at."DefaultDeliveryMode"

FROM __mj."vwArtifactVersions" av
INNER JOIN __mj."vwArtifacts" a ON av."ArtifactID" = a."ID"
INNER JOIN __mj."vwArtifactTypes" at ON a."TypeID" = at."ID"

WHERE av."ID" IN {{ versionIds | sqlIn }}
  AND EXISTS (
      SELECT 1
      FROM "ReadableArtifacts" ra
      WHERE ra."ID" = a."ID"
  )
ORDER BY av."__mj_CreatedAt" ASC, av."VersionNumber" ASC
';
  p_ID := '3659BD9A-71AF-448E-8567-6E531BA58BBA';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuerySQL'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuerySQL"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuerySQL"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuery (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- Get Conversation Artifacts For Agent
-- Returns all OUTPUT artifacts with their versions and configurations for AI agent requests
-- Includes Configuration field needed to extract component specs for modification workflows
--
-- Parameters:
--   ConversationID (required): The conversation to get artifacts from
--   AgentID (optional): Filter to only artifacts created by this specific agent ID
--
-- This query returns a flat result set with one row per artifact version, including the
-- ConversationDetailID that created each version. The SDK groups these into artifacts with versions.

WITH ReadableCollections AS (
    SELECT c.ID, 0 AS Depth
    FROM [__mj].[vwCollections] c
    WHERE c.OwnerID = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM [__mj].[vwCollectionPermissions] cp
           WHERE cp.CollectionID = c.ID
             AND cp.UserID = {{ Context.UserID | sqlString }}
             AND (cp.CanRead = 1 OR cp.CanEdit = 1 OR cp.CanDelete = 1 OR cp.CanShare = 1)
       )

    UNION ALL

    SELECT child.ID, rc.Depth + 1 AS Depth
    FROM [__mj].[vwCollections] child
    INNER JOIN ReadableCollections rc ON child.ParentID = rc.ID
    WHERE rc.Depth < 15
),
ReadableArtifacts AS (
    SELECT a_root.ID
    FROM [__mj].[vwArtifacts] a_root
    WHERE (
          a_root.UserID = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwArtifactPermissions] ap
              WHERE ap.ArtifactID = a_root.ID
                AND ap.UserID = {{ Context.UserID | sqlString }}
                AND (ap.CanRead = 1 OR ap.CanEdit = 1 OR ap.CanDelete = 1 OR ap.CanShare = 1)
          )
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwCollectionArtifacts] ca
              INNER JOIN [__mj].[vwArtifactVersions] av_ca ON ca.ArtifactVersionID = av_ca.ID
              INNER JOIN ReadableCollections rc ON ca.CollectionID = rc.ID
              WHERE av_ca.ArtifactID = a_root.ID
          )
      )
)
SELECT
    -- Artifact fields
    a.ID as ArtifactID,
    a.Name as ArtifactName,
    a.Description as ArtifactDescription,
    a.Type as ArtifactType, 
    a.Visibility as SharingScope,
    a.Comments as ArtifactComments,
    a.__mj_CreatedAt as ArtifactCreatedAt,
    a.__mj_UpdatedAt as ArtifactUpdatedAt,

    -- Artifact Type details
    at.ID as ArtifactTypeID,
    at.Name as ArtifactTypeName,
    at.Description as ArtifactTypeDescription,
    at.ContentType as ArtifactTypeContentType,
    at.__mj_CreatedAt as ArtifactTypeCreatedAt,
    at.__mj_UpdatedAt as ArtifactTypeUpdatedAt,

    -- Version fields
    av.ID as VersionID,
    av.VersionNumber as Version,
    av.Configuration,
    av.Content,
    av.Comments as VersionComments,
    av.__mj_CreatedAt as VersionCreatedAt,
    av.__mj_UpdatedAt as VersionUpdatedAt,

    -- ConversationDetailID that created this version (from join table)
    cda.ConversationDetailID

FROM [__mj].[vwConversationDetailArtifacts] cda
INNER JOIN [__mj].[vwArtifactVersions] av ON cda.ArtifactVersionID = av.ID
INNER JOIN [__mj].[vwArtifacts] a ON av.ArtifactID = a.ID
INNER JOIN [__mj].[vwArtifactTypes] at ON a.TypeID = at.ID
INNER JOIN [__mj].[vwConversationDetails] cd ON cda.ConversationDetailID = cd.ID
INNER JOIN [__mj].[vwConversations] conv ON cd.ConversationID = conv.ID

WHERE cd.ConversationID = {{ ConversationID | sqlString }}
  AND cda.Direction = ''Output''  -- Only artifacts produced by agents (not inputs)
  AND (
      conv.UserID = {{ Context.UserID | sqlString }}
      OR (
          conv.AnchorType IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwResourcePermissions] rp_conv
                  WHERE rp_conv.ResourceTypeID = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv.ResourceRecordID) = LOWER(CAST(conv.ID AS NVARCHAR(36)))
                    AND rp_conv.Status = ''Approved''
                    AND (
                        (rp_conv.Type = ''User'' AND rp_conv.UserID = {{ Context.UserID | sqlString }})
                        OR (rp_conv.Type = ''Role'' AND EXISTS (
                            SELECT 1 FROM [__mj].[vwUserRoles] ur_conv
                            WHERE ur_conv.UserID = {{ Context.UserID | sqlString }} AND ur_conv.RoleID = rp_conv.RoleID
                        ))
                    )
              )
              OR (
                  (conv.AdditionalData LIKE ''%"inheritFolderAccess":true%'' OR conv.AdditionalData LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM [__mj].[vwProjects] p_conv
                      WHERE p_conv.ID = conv.ProjectID
                        AND (
                            p_conv.OwnerUserID IS NULL
                            OR p_conv.OwnerUserID = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM [__mj].[vwResourcePermissions] rp_folder
                                WHERE rp_folder.ResourceTypeID = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder.ResourceRecordID) = LOWER(CAST(p_conv.ID AS NVARCHAR(36)))
                                  AND rp_folder.Status = ''Approved''
                                  AND (
                                      (rp_folder.Type = ''User'' AND rp_folder.UserID = {{ Context.UserID | sqlString }})
                                      OR (rp_folder.Type = ''Role'' AND EXISTS (
                                          SELECT 1 FROM [__mj].[vwUserRoles] ur_folder
                                          WHERE ur_folder.UserID = {{ Context.UserID | sqlString }} AND ur_folder.RoleID = rp_folder.RoleID
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv.AnchorType IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_art_acl
                  INNER JOIN ReadableArtifacts ra_conv ON LOWER(CAST(ra_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_art_acl.ID = conv.LinkedEntityID
                    AND e_art_acl.Name = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_col_acl
                  INNER JOIN ReadableCollections rc_conv ON LOWER(CAST(rc_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_col_acl.ID = conv.LinkedEntityID
                    AND e_col_acl.Name = ''MJ: Collections''
              )
          )
      )
  )
  AND EXISTS (
      SELECT 1
      FROM ReadableArtifacts ra
      WHERE ra.ID = a.ID
  )
  {% if AgentID %}
  AND cd.AgentID = {{ AgentID | sqlString }}  -- Optional: filter by specific agent ID
  {% endif %}

ORDER BY a.__mj_CreatedAt ASC, av.VersionNumber ASC
';
  p_ID := 'A1B2C3D4-E5F6-4789-ABCD-123456789ABC';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuery'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuery"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuery"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuerySQL (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- PostgreSQL variant: Get Conversation Artifacts For Agent
-- Mirrors get-conversation-artifacts-for-agent.sql for PG. Differences:
--   * `[__mj].[X]` → `__mj."X"` (schema brackets removed, view names quoted).
--   * Bare PascalCase column refs double-quoted to survive PG''s case-folding.

WITH RECURSIVE "ReadableCollections" AS (
    SELECT c."ID", 0 AS "Depth"
    FROM __mj."vwCollections" c
    WHERE c."OwnerID" = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM __mj."vwCollectionPermissions" cp
           WHERE cp."CollectionID" = c."ID"
             AND cp."UserID" = {{ Context.UserID | sqlString }}
             AND (cp."CanRead" = true OR cp."CanEdit" = true OR cp."CanDelete" = true OR cp."CanShare" = true)
       )

    UNION ALL

    SELECT child."ID", rc."Depth" + 1 AS "Depth"
    FROM __mj."vwCollections" child
    INNER JOIN "ReadableCollections" rc ON child."ParentID" = rc."ID"
    WHERE rc."Depth" < 15
),
"ReadableArtifacts" AS (
    SELECT a_root."ID"
    FROM __mj."vwArtifacts" a_root
    WHERE (
          a_root."UserID" = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM __mj."vwArtifactPermissions" ap
              WHERE ap."ArtifactID" = a_root."ID"
                AND ap."UserID" = {{ Context.UserID | sqlString }}
                AND (ap."CanRead" = true OR ap."CanEdit" = true OR ap."CanDelete" = true OR ap."CanShare" = true)
          )
          OR EXISTS (
              SELECT 1
              FROM __mj."vwCollectionArtifacts" ca
              INNER JOIN __mj."vwArtifactVersions" av_ca ON ca."ArtifactVersionID" = av_ca."ID"
              INNER JOIN "ReadableCollections" rc ON ca."CollectionID" = rc."ID"
              WHERE av_ca."ArtifactID" = a_root."ID"
          )
      )
)
SELECT
    -- Artifact fields
    a."ID" AS "ArtifactID",
    a."Name" AS "ArtifactName",
    a."Description" AS "ArtifactDescription",
    a."Type" AS "ArtifactType",
    a."Visibility" AS "SharingScope",
    a."Comments" AS "ArtifactComments",
    a."__mj_CreatedAt" AS "ArtifactCreatedAt",
    a."__mj_UpdatedAt" AS "ArtifactUpdatedAt",

    -- Artifact Type details
    at."ID" AS "ArtifactTypeID",
    at."Name" AS "ArtifactTypeName",
    at."Description" AS "ArtifactTypeDescription",
    at."ContentType" AS "ArtifactTypeContentType",
    at."__mj_CreatedAt" AS "ArtifactTypeCreatedAt",
    at."__mj_UpdatedAt" AS "ArtifactTypeUpdatedAt",

    -- Version fields
    av."ID" AS "VersionID",
    av."VersionNumber" AS "Version",
    av."Configuration",
    av."Content",
    av."Comments" AS "VersionComments",
    av."__mj_CreatedAt" AS "VersionCreatedAt",
    av."__mj_UpdatedAt" AS "VersionUpdatedAt",

    -- ConversationDetailID that created this version (from join table)
    cda."ConversationDetailID"

FROM __mj."vwConversationDetailArtifacts" cda
INNER JOIN __mj."vwArtifactVersions" av ON cda."ArtifactVersionID" = av."ID"
INNER JOIN __mj."vwArtifacts" a ON av."ArtifactID" = a."ID"
INNER JOIN __mj."vwArtifactTypes" at ON a."TypeID" = at."ID"
INNER JOIN __mj."vwConversationDetails" cd ON cda."ConversationDetailID" = cd."ID"
INNER JOIN __mj."vwConversations" conv ON cd."ConversationID" = conv."ID"

WHERE cd."ConversationID" = {{ ConversationID | sqlString }}
  AND cda."Direction" = ''Output''  -- Only artifacts produced by agents (not inputs)
  AND (
      conv."UserID" = {{ Context.UserID | sqlString }}
      OR (
          conv."AnchorType" IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwResourcePermissions" rp_conv
                  WHERE rp_conv."ResourceTypeID" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv."ResourceRecordID") = LOWER(conv."ID"::text)
                    AND rp_conv."Status" = ''Approved''
                    AND (
                        (rp_conv."Type" = ''User'' AND rp_conv."UserID" = {{ Context.UserID | sqlString }})
                        OR (rp_conv."Type" = ''Role'' AND EXISTS (
                            SELECT 1 FROM __mj."vwUserRoles" ur_conv
                            WHERE ur_conv."UserID" = {{ Context.UserID | sqlString }} AND ur_conv."RoleID" = rp_conv."RoleID"
                        ))
                    )
              )
              OR (
                  (conv."AdditionalData" LIKE ''%"inheritFolderAccess":true%'' OR conv."AdditionalData" LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM __mj."vwProjects" p_conv
                      WHERE p_conv."ID" = conv."ProjectID"
                        AND (
                            p_conv."OwnerUserID" IS NULL
                            OR p_conv."OwnerUserID" = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM __mj."vwResourcePermissions" rp_folder
                                WHERE rp_folder."ResourceTypeID" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder."ResourceRecordID") = LOWER(p_conv."ID"::text)
                                  AND rp_folder."Status" = ''Approved''
                                  AND (
                                      (rp_folder."Type" = ''User'' AND rp_folder."UserID" = {{ Context.UserID | sqlString }})
                                      OR (rp_folder."Type" = ''Role'' AND EXISTS (
                                          SELECT 1 FROM __mj."vwUserRoles" ur_folder
                                          WHERE ur_folder."UserID" = {{ Context.UserID | sqlString }} AND ur_folder."RoleID" = rp_folder."RoleID"
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv."AnchorType" IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_art_acl
                  INNER JOIN "ReadableArtifacts" ra_conv ON LOWER(ra_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_art_acl."ID" = conv."LinkedEntityID"
                    AND e_art_acl."Name" = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_col_acl
                  INNER JOIN "ReadableCollections" rc_conv ON LOWER(rc_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_col_acl."ID" = conv."LinkedEntityID"
                    AND e_col_acl."Name" = ''MJ: Collections''
              )
          )
      )
  )
  AND EXISTS (
      SELECT 1
      FROM "ReadableArtifacts" ra
      WHERE ra."ID" = a."ID"
  )
  {% if AgentID %}
  AND cd."AgentID" = {{ AgentID | sqlString }}  -- Optional: filter by specific agent ID
  {% endif %}

ORDER BY a."__mj_CreatedAt" ASC, av."VersionNumber" ASC
';
  p_ID := '2C658D35-AD53-453C-A52A-57DDB7A036B6';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuerySQL'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuerySQL"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuerySQL"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuery (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- Get Conversation Artifacts Map - Optimized for quick display with lazy loading
-- Returns basic artifact info for a conversation without loading full content
-- This query is optimized for performance by:
--   1. Using JOINs instead of separate queries
--   2. Excluding the Content field to reduce payload size
--   3. Filtering server-side for efficiency
-- Security note: Anchored conversations require non-SQL-scoped Artifacts/Collections anchors (`vwEntities`)
-- rather than evaluating TypeScript FieldSecuritySQLGate restrictedFields per anchor entity.
WITH ReadableCollections AS (
    SELECT c.ID, 0 AS Depth
    FROM [__mj].[vwCollections] c
    WHERE c.OwnerID = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM [__mj].[vwCollectionPermissions] cp
           WHERE cp.CollectionID = c.ID
             AND cp.UserID = {{ Context.UserID | sqlString }}
             AND (cp.CanRead = 1 OR cp.CanEdit = 1 OR cp.CanDelete = 1 OR cp.CanShare = 1)
       )

    UNION ALL

    SELECT child.ID, rc.Depth + 1 AS Depth
    FROM [__mj].[vwCollections] child
    INNER JOIN ReadableCollections rc ON child.ParentID = rc.ID
    WHERE rc.Depth < 15
),
ReadableArtifacts AS (
    SELECT a_root.ID
    FROM [__mj].[vwArtifacts] a_root
    WHERE (
          a_root.UserID = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwArtifactPermissions] ap
              WHERE ap.ArtifactID = a_root.ID
                AND ap.UserID = {{ Context.UserID | sqlString }}
                AND (ap.CanRead = 1 OR ap.CanEdit = 1 OR ap.CanDelete = 1 OR ap.CanShare = 1)
          )
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwCollectionArtifacts] ca
              INNER JOIN [__mj].[vwArtifactVersions] av_ca ON ca.ArtifactVersionID = av_ca.ID
              INNER JOIN ReadableCollections rc ON ca.CollectionID = rc.ID
              WHERE av_ca.ArtifactID = a_root.ID
          )
      )
)
SELECT
    cda.ConversationDetailID,
    cda.Direction,
    av.ID as ArtifactVersionID,
    av.VersionNumber,
    av.ArtifactID,
    a.Name as ArtifactName, 
    a.Type as ArtifactType, 
    a.Description as ArtifactDescription
FROM [__mj].[vwConversationDetailArtifacts] cda
INNER JOIN [__mj].[vwArtifactVersions] av ON cda.ArtifactVersionID = av.ID
INNER JOIN [__mj].[vwArtifacts] a ON av.ArtifactID = a.ID
INNER JOIN [__mj].[vwConversationDetails] cd ON cda.ConversationDetailID = cd.ID
INNER JOIN [__mj].[vwConversations] conv ON cd.ConversationID = conv.ID
WHERE cd.ConversationID = {{ ConversationID | sqlString }}
  AND cda.Direction = ''Output''
  AND (
      conv.UserID = {{ Context.UserID | sqlString }}
      OR (
          conv.AnchorType IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwResourcePermissions] rp_conv
                  WHERE rp_conv.ResourceTypeID = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv.ResourceRecordID) = LOWER(CAST(conv.ID AS NVARCHAR(36)))
                    AND rp_conv.Status = ''Approved''
                    AND (
                        (rp_conv.Type = ''User'' AND rp_conv.UserID = {{ Context.UserID | sqlString }})
                        OR (rp_conv.Type = ''Role'' AND EXISTS (
                            SELECT 1 FROM [__mj].[vwUserRoles] ur_conv
                            WHERE ur_conv.UserID = {{ Context.UserID | sqlString }} AND ur_conv.RoleID = rp_conv.RoleID
                        ))
                    )
              )
              OR (
                  (conv.AdditionalData LIKE ''%"inheritFolderAccess":true%'' OR conv.AdditionalData LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM [__mj].[vwProjects] p_conv
                      WHERE p_conv.ID = conv.ProjectID
                        AND (
                            p_conv.OwnerUserID IS NULL
                            OR p_conv.OwnerUserID = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM [__mj].[vwResourcePermissions] rp_folder
                                WHERE rp_folder.ResourceTypeID = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder.ResourceRecordID) = LOWER(CAST(p_conv.ID AS NVARCHAR(36)))
                                  AND rp_folder.Status = ''Approved''
                                  AND (
                                      (rp_folder.Type = ''User'' AND rp_folder.UserID = {{ Context.UserID | sqlString }})
                                      OR (rp_folder.Type = ''Role'' AND EXISTS (
                                          SELECT 1 FROM [__mj].[vwUserRoles] ur_folder
                                          WHERE ur_folder.UserID = {{ Context.UserID | sqlString }} AND ur_folder.RoleID = rp_folder.RoleID
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv.AnchorType IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_art_acl
                  INNER JOIN ReadableArtifacts ra_conv ON LOWER(CAST(ra_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_art_acl.ID = conv.LinkedEntityID
                    AND e_art_acl.Name = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_col_acl
                  INNER JOIN ReadableCollections rc_conv ON LOWER(CAST(rc_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_col_acl.ID = conv.LinkedEntityID
                    AND e_col_acl.Name = ''MJ: Collections''
              )
          )
      )
  )
  AND EXISTS (
      SELECT 1
      FROM ReadableArtifacts ra
      WHERE ra.ID = a.ID
  )
ORDER BY cda.__mj_CreatedAt, av.VersionNumber
';
  p_ID := 'EE272535-9D1D-4E4B-8613-1332CB564501';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuery'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuery"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuery"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuerySQL (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- PostgreSQL variant: Get Conversation Artifacts Map — basic artifact info for a conversation, without
-- the full content.
-- Mirrors get-conversation-artifacts-map.sql. Differences:
--   * `[__mj].[X]` → `__mj."X"`; column names double-quoted, since PG folds unquoted names to lower case.
-- Security note: Anchored conversations require non-SQL-scoped Artifacts/Collections anchors (`vwEntities`)
-- rather than evaluating TypeScript FieldSecuritySQLGate restrictedFields per anchor entity.
WITH RECURSIVE "ReadableCollections" AS (
    SELECT c."ID", 0 AS "Depth"
    FROM __mj."vwCollections" c
    WHERE c."OwnerID" = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM __mj."vwCollectionPermissions" cp
           WHERE cp."CollectionID" = c."ID"
             AND cp."UserID" = {{ Context.UserID | sqlString }}
             AND (cp."CanRead" = true OR cp."CanEdit" = true OR cp."CanDelete" = true OR cp."CanShare" = true)
       )

    UNION ALL

    SELECT child."ID", rc."Depth" + 1 AS "Depth"
    FROM __mj."vwCollections" child
    INNER JOIN "ReadableCollections" rc ON child."ParentID" = rc."ID"
    WHERE rc."Depth" < 15
),
"ReadableArtifacts" AS (
    SELECT a_root."ID"
    FROM __mj."vwArtifacts" a_root
    WHERE (
          a_root."UserID" = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM __mj."vwArtifactPermissions" ap
              WHERE ap."ArtifactID" = a_root."ID"
                AND ap."UserID" = {{ Context.UserID | sqlString }}
                AND (ap."CanRead" = true OR ap."CanEdit" = true OR ap."CanDelete" = true OR ap."CanShare" = true)
          )
          OR EXISTS (
              SELECT 1
              FROM __mj."vwCollectionArtifacts" ca
              INNER JOIN __mj."vwArtifactVersions" av_ca ON ca."ArtifactVersionID" = av_ca."ID"
              INNER JOIN "ReadableCollections" rc ON ca."CollectionID" = rc."ID"
              WHERE av_ca."ArtifactID" = a_root."ID"
          )
      )
)
SELECT
    cda."ConversationDetailID",
    cda."Direction",
    av."ID" AS "ArtifactVersionID",
    av."VersionNumber",
    av."ArtifactID",
    a."Name" AS "ArtifactName",
    a."Type" AS "ArtifactType",
    a."Description" AS "ArtifactDescription"
FROM __mj."vwConversationDetailArtifacts" cda
INNER JOIN __mj."vwArtifactVersions" av ON cda."ArtifactVersionID" = av."ID"
INNER JOIN __mj."vwArtifacts" a ON av."ArtifactID" = a."ID"
INNER JOIN __mj."vwConversationDetails" cd ON cda."ConversationDetailID" = cd."ID"
INNER JOIN __mj."vwConversations" conv ON cd."ConversationID" = conv."ID"
WHERE cd."ConversationID" = {{ ConversationID | sqlString }}
  AND cda."Direction" = ''Output''
  AND (
      conv."UserID" = {{ Context.UserID | sqlString }}
      OR (
          conv."AnchorType" IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwResourcePermissions" rp_conv
                  WHERE rp_conv."ResourceTypeID" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv."ResourceRecordID") = LOWER(conv."ID"::text)
                    AND rp_conv."Status" = ''Approved''
                    AND (
                        (rp_conv."Type" = ''User'' AND rp_conv."UserID" = {{ Context.UserID | sqlString }})
                        OR (rp_conv."Type" = ''Role'' AND EXISTS (
                            SELECT 1 FROM __mj."vwUserRoles" ur_conv
                            WHERE ur_conv."UserID" = {{ Context.UserID | sqlString }} AND ur_conv."RoleID" = rp_conv."RoleID"
                        ))
                    )
              )
              OR (
                  (conv."AdditionalData" LIKE ''%"inheritFolderAccess":true%'' OR conv."AdditionalData" LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM __mj."vwProjects" p_conv
                      WHERE p_conv."ID" = conv."ProjectID"
                        AND (
                            p_conv."OwnerUserID" IS NULL
                            OR p_conv."OwnerUserID" = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM __mj."vwResourcePermissions" rp_folder
                                WHERE rp_folder."ResourceTypeID" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder."ResourceRecordID") = LOWER(p_conv."ID"::text)
                                  AND rp_folder."Status" = ''Approved''
                                  AND (
                                      (rp_folder."Type" = ''User'' AND rp_folder."UserID" = {{ Context.UserID | sqlString }})
                                      OR (rp_folder."Type" = ''Role'' AND EXISTS (
                                          SELECT 1 FROM __mj."vwUserRoles" ur_folder
                                          WHERE ur_folder."UserID" = {{ Context.UserID | sqlString }} AND ur_folder."RoleID" = rp_folder."RoleID"
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv."AnchorType" IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_art_acl
                  INNER JOIN "ReadableArtifacts" ra_conv ON LOWER(ra_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_art_acl."ID" = conv."LinkedEntityID"
                    AND e_art_acl."Name" = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_col_acl
                  INNER JOIN "ReadableCollections" rc_conv ON LOWER(rc_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_col_acl."ID" = conv."LinkedEntityID"
                    AND e_col_acl."Name" = ''MJ: Collections''
              )
          )
      )
  )
  AND EXISTS (
      SELECT 1
      FROM "ReadableArtifacts" ra
      WHERE ra."ID" = a."ID"
  )
ORDER BY cda."__mj_CreatedAt", av."VersionNumber"
';
  p_ID := '18717A30-0910-4E84-8FA7-BBA194E13AFF';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuerySQL'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuerySQL"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuerySQL"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuery (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- Get Conversation Complete - Single optimized query for conversation loading
-- Returns ALL data needed to display a conversation: messages, agent runs, and artifacts
-- Uses JSON aggregation to include related data without row multiplication
-- This replaces 4 separate queries with 1 query for ~70% performance improvement
-- Security note: Anchored conversations require non-SQL-scoped Artifacts/Collections anchors (`vwEntities`)
-- rather than evaluating TypeScript FieldSecuritySQLGate restrictedFields per anchor entity.
WITH ReadableCollections AS (
    SELECT c.ID, 0 AS Depth
    FROM [__mj].[vwCollections] c
    WHERE c.OwnerID = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM [__mj].[vwCollectionPermissions] cp
           WHERE cp.CollectionID = c.ID
             AND cp.UserID = {{ Context.UserID | sqlString }}
             AND (cp.CanRead = 1 OR cp.CanEdit = 1 OR cp.CanDelete = 1 OR cp.CanShare = 1)
       )

    UNION ALL

    SELECT child.ID, rc.Depth + 1 AS Depth
    FROM [__mj].[vwCollections] child
    INNER JOIN ReadableCollections rc ON child.ParentID = rc.ID
    WHERE rc.Depth < 15
),
ReadableArtifacts AS (
    SELECT a_root.ID
    FROM [__mj].[vwArtifacts] a_root
    WHERE (
          a_root.UserID = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwArtifactPermissions] ap
              WHERE ap.ArtifactID = a_root.ID
                AND ap.UserID = {{ Context.UserID | sqlString }}
                AND (ap.CanRead = 1 OR ap.CanEdit = 1 OR ap.CanDelete = 1 OR ap.CanShare = 1)
          )
          OR EXISTS (
              SELECT 1
              FROM [__mj].[vwCollectionArtifacts] ca
              INNER JOIN [__mj].[vwArtifactVersions] av_ca ON ca.ArtifactVersionID = av_ca.ID
              INNER JOIN ReadableCollections rc ON ca.CollectionID = rc.ID
              WHERE av_ca.ArtifactID = a_root.ID
          )
      )
)
SELECT
    -- Conversation Detail fields (all fields needed for display)
    cd.*,

    -- User Avatar fields from vwUsers (for message display)
    -- These fields come from the LEFT JOIN to User table in vwConversationDetails
    u.UserImageURL,
    u.UserImageIconClass,

    -- Agent Runs as JSON array (0-1 per conversation detail)
    -- Only includes fields needed for display in the gear icon
    (
        SELECT
            ar.ID, 
            ar.AgentID,
            ar.Agent,
            ar.ParentRunID,
            ar.ContinuationDepth,
            ar.Status,
            ar.__mj_CreatedAt,
            ar.__mj_UpdatedAt,
            ar.TotalPromptTokensUsed,
            ar.TotalCompletionTokensUsed,
            ar.TotalCost,
            ar.ConversationDetailID
        FROM [__mj].[vwAIAgentRuns] ar
        WHERE ar.ConversationDetailID = cd.ID
        ORDER BY
            CASE WHEN ar.ParentRunID IS NULL THEN 0 ELSE 1 END ASC,
            ISNULL(ar.ContinuationDepth, 0) ASC,
            ar.__mj_CreatedAt DESC
        FOR JSON PATH
    ) as AgentRunsJSON,

    -- Artifacts as JSON array (0-N per conversation detail)
    -- Only includes fields needed for display in artifact cards
    -- Excludes heavy Content field for performance
    (
        SELECT
            cda.ConversationDetailID,
            cda.Direction,
            av.ID as ArtifactVersionID,
            av.VersionNumber,
            av.Name as VersionName,
            av.Description as VersionDescription,
            av.__mj_CreatedAt as VersionCreatedAt,
            av.ArtifactID,
            a.Name as ArtifactName,
            a.Type as ArtifactType,
            a.Description as ArtifactDescription,
            a.Visibility as Visibility
        FROM [__mj].[vwConversationDetailArtifacts] cda
        INNER JOIN [__mj].[vwArtifactVersions] av ON cda.ArtifactVersionID = av.ID
        INNER JOIN [__mj].[vwArtifacts] a ON av.ArtifactID = a.ID
        WHERE cda.ConversationDetailID = cd.ID
          AND cda.Direction = ''Output''
          AND EXISTS (
              SELECT 1
              FROM ReadableArtifacts ra
              WHERE ra.ID = a.ID
          )
        ORDER BY cda.__mj_CreatedAt, av.VersionNumber
        FOR JSON PATH
    ) as ArtifactsJSON,

    -- Ratings as JSON array (0-N per conversation detail)
    -- Includes all user ratings for multi-user support
    (
        SELECT
            cdr.ID,
            cdr.UserID,
            cdr.Rating,
            cdr.Comments,
            cdr.__mj_CreatedAt,
            u.Name as UserName
        FROM [__mj].[vwConversationDetailRatings] cdr
        INNER JOIN [__mj].[vwUsers] u ON cdr.UserID = u.ID
        WHERE cdr.ConversationDetailID = cd.ID
        ORDER BY cdr.__mj_CreatedAt DESC
        FOR JSON PATH
    ) as RatingsJSON

FROM [__mj].[vwConversationDetails] cd
INNER JOIN [__mj].[vwConversations] conv ON cd.ConversationID = conv.ID
LEFT OUTER JOIN [__mj].[vwUsers] u ON cd.UserID = u.ID
WHERE cd.ConversationID = {{ ConversationID | sqlString }}
  AND (
      conv.UserID = {{ Context.UserID | sqlString }}
      OR (
          conv.AnchorType IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwResourcePermissions] rp_conv
                  WHERE rp_conv.ResourceTypeID = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv.ResourceRecordID) = LOWER(CAST(conv.ID AS NVARCHAR(36)))
                    AND rp_conv.Status = ''Approved''
                    AND (
                        (rp_conv.Type = ''User'' AND rp_conv.UserID = {{ Context.UserID | sqlString }})
                        OR (rp_conv.Type = ''Role'' AND EXISTS (
                            SELECT 1 FROM [__mj].[vwUserRoles] ur_conv
                            WHERE ur_conv.UserID = {{ Context.UserID | sqlString }} AND ur_conv.RoleID = rp_conv.RoleID
                        ))
                    )
              )
              OR (
                  (conv.AdditionalData LIKE ''%"inheritFolderAccess":true%'' OR conv.AdditionalData LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM [__mj].[vwProjects] p_conv
                      WHERE p_conv.ID = conv.ProjectID
                        AND (
                            p_conv.OwnerUserID IS NULL
                            OR p_conv.OwnerUserID = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM [__mj].[vwResourcePermissions] rp_folder
                                WHERE rp_folder.ResourceTypeID = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder.ResourceRecordID) = LOWER(CAST(p_conv.ID AS NVARCHAR(36)))
                                  AND rp_folder.Status = ''Approved''
                                  AND (
                                      (rp_folder.Type = ''User'' AND rp_folder.UserID = {{ Context.UserID | sqlString }})
                                      OR (rp_folder.Type = ''Role'' AND EXISTS (
                                          SELECT 1 FROM [__mj].[vwUserRoles] ur_folder
                                          WHERE ur_folder.UserID = {{ Context.UserID | sqlString }} AND ur_folder.RoleID = rp_folder.RoleID
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv.AnchorType IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_art_acl
                  INNER JOIN ReadableArtifacts ra_conv ON LOWER(CAST(ra_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_art_acl.ID = conv.LinkedEntityID
                    AND e_art_acl.Name = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_col_acl
                  INNER JOIN ReadableCollections rc_conv ON LOWER(CAST(rc_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_col_acl.ID = conv.LinkedEntityID
                    AND e_col_acl.Name = ''MJ: Collections''
              )
          )
      )
  )
ORDER BY cd.__mj_CreatedAt ASC
';
  p_ID := '8F84DFB4-C38E-4B8D-80E7-9CCF30039E77';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuery'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuery"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuery"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;

-- Save spUpdateQuerySQL (core SP call only)
DO $mj$
DECLARE
  p_SQL TEXT;
  p_ID UUID;
BEGIN
  p_SQL := '-- PostgreSQL variant: Get Conversation Complete - single-query conversation load
-- Mirrors get-conversation-complete.sql for PG. Differences:
--   * `[__mj].[X]` → `__mj."X"` (schema brackets removed, view name double-quoted).
--   * Bare PascalCase column refs double-quoted to survive PG''s case-folding.
--   * `(SELECT ... FOR JSON PATH)` rewritten as
--     `(SELECT json_agg(json_build_object(...)) FROM ...)` which produces an
--     equivalent JSON-array shape. Output cast to text via `::text` so consumers
--     that previously received a JSON string keep receiving a JSON string
--     (T-SQL FOR JSON PATH returns a string, not an array of rows).
--   * `cd.*` is preserved as-is — PG''s SELECT * doesn''t need quoting per-column.
-- Security note: Anchored conversations require non-SQL-scoped Artifacts/Collections anchors (`vwEntities`)
-- rather than evaluating TypeScript FieldSecuritySQLGate restrictedFields per anchor entity.
WITH RECURSIVE "ReadableCollections" AS (
    SELECT c."ID", 0 AS "Depth"
    FROM __mj."vwCollections" c
    WHERE c."OwnerID" = {{ Context.UserID | sqlString }}
       OR EXISTS (
           SELECT 1
           FROM __mj."vwCollectionPermissions" cp
           WHERE cp."CollectionID" = c."ID"
             AND cp."UserID" = {{ Context.UserID | sqlString }}
             AND (cp."CanRead" = true OR cp."CanEdit" = true OR cp."CanDelete" = true OR cp."CanShare" = true)
       )

    UNION ALL

    SELECT child."ID", rc."Depth" + 1 AS "Depth"
    FROM __mj."vwCollections" child
    INNER JOIN "ReadableCollections" rc ON child."ParentID" = rc."ID"
    WHERE rc."Depth" < 15
),
"ReadableArtifacts" AS (
    SELECT a_root."ID"
    FROM __mj."vwArtifacts" a_root
    WHERE (
          a_root."UserID" = {{ Context.UserID | sqlString }}
          OR EXISTS (
              SELECT 1
              FROM __mj."vwArtifactPermissions" ap
              WHERE ap."ArtifactID" = a_root."ID"
                AND ap."UserID" = {{ Context.UserID | sqlString }}
                AND (ap."CanRead" = true OR ap."CanEdit" = true OR ap."CanDelete" = true OR ap."CanShare" = true)
          )
          OR EXISTS (
              SELECT 1
              FROM __mj."vwCollectionArtifacts" ca
              INNER JOIN __mj."vwArtifactVersions" av_ca ON ca."ArtifactVersionID" = av_ca."ID"
              INNER JOIN "ReadableCollections" rc ON ca."CollectionID" = rc."ID"
              WHERE av_ca."ArtifactID" = a_root."ID"
          )
      )
)
SELECT
    -- Conversation Detail fields (all fields needed for display)
    cd.*,

    -- User Avatar fields from vwUsers (for message display)
    u."UserImageURL",
    u."UserImageIconClass",

    -- Agent Runs as JSON array (0-1 per conversation detail)
    (
        SELECT json_agg(json_build_object(
            ''ID'', ar."ID",
            ''AgentID'', ar."AgentID",
            ''Agent'', ar."Agent",
            ''ParentRunID'', ar."ParentRunID",
            ''ContinuationDepth'', ar."ContinuationDepth",
            ''Status'', ar."Status",
            ''__mj_CreatedAt'', ar."__mj_CreatedAt",
            ''__mj_UpdatedAt'', ar."__mj_UpdatedAt",
            ''TotalPromptTokensUsed'', ar."TotalPromptTokensUsed",
            ''TotalCompletionTokensUsed'', ar."TotalCompletionTokensUsed",
            ''TotalCost'', ar."TotalCost",
            ''ConversationDetailID'', ar."ConversationDetailID"
        ) ORDER BY
            CASE WHEN ar."ParentRunID" IS NULL THEN 0 ELSE 1 END ASC,
            COALESCE(ar."ContinuationDepth", 0) ASC,
            ar."__mj_CreatedAt" DESC)::text
        FROM __mj."vwAIAgentRuns" ar
        WHERE ar."ConversationDetailID" = cd."ID"
    ) AS "AgentRunsJSON",

    -- Artifacts as JSON array (0-N per conversation detail)
    -- Excludes heavy Content field for performance.
    (
        SELECT json_agg(json_build_object(
            ''ConversationDetailID'', cda."ConversationDetailID",
            ''Direction'', cda."Direction",
            ''ArtifactVersionID'', av."ID",
            ''VersionNumber'', av."VersionNumber",
            ''VersionName'', av."Name",
            ''VersionDescription'', av."Description",
            ''VersionCreatedAt'', av."__mj_CreatedAt",
            ''ArtifactID'', av."ArtifactID",
            ''ArtifactName'', a."Name",
            ''ArtifactType'', a."Type",
            ''ArtifactDescription'', a."Description",
            ''Visibility'', a."Visibility"
        ) ORDER BY cda."__mj_CreatedAt", av."VersionNumber")::text
        FROM __mj."vwConversationDetailArtifacts" cda
        INNER JOIN __mj."vwArtifactVersions" av ON cda."ArtifactVersionID" = av."ID"
        INNER JOIN __mj."vwArtifacts" a ON av."ArtifactID" = a."ID"
        WHERE cda."ConversationDetailID" = cd."ID"
          AND cda."Direction" = ''Output''
          AND EXISTS (
              SELECT 1
              FROM "ReadableArtifacts" ra
              WHERE ra."ID" = a."ID"
          )
    ) AS "ArtifactsJSON",

    -- Ratings as JSON array (0-N per conversation detail)
    (
        SELECT json_agg(json_build_object(
            ''ID'', cdr."ID",
            ''UserID'', cdr."UserID",
            ''Rating'', cdr."Rating",
            ''Comments'', cdr."Comments",
            ''__mj_CreatedAt'', cdr."__mj_CreatedAt",
            ''UserName'', u2."Name"
        ) ORDER BY cdr."__mj_CreatedAt" DESC)::text
        FROM __mj."vwConversationDetailRatings" cdr
        INNER JOIN __mj."vwUsers" u2 ON cdr."UserID" = u2."ID"
        WHERE cdr."ConversationDetailID" = cd."ID"
    ) AS "RatingsJSON"

FROM __mj."vwConversationDetails" cd
INNER JOIN __mj."vwConversations" conv ON cd."ConversationID" = conv."ID"
LEFT OUTER JOIN __mj."vwUsers" u ON cd."UserID" = u."ID"
WHERE cd."ConversationID" = {{ ConversationID | sqlString }}
  AND (
      conv."UserID" = {{ Context.UserID | sqlString }}
      OR (
          conv."AnchorType" IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwResourcePermissions" rp_conv
                  WHERE rp_conv."ResourceTypeID" = ''81D4BC3D-9FEB-EF11-B01A-286B35C04427''
                    AND LOWER(rp_conv."ResourceRecordID") = LOWER(conv."ID"::text)
                    AND rp_conv."Status" = ''Approved''
                    AND (
                        (rp_conv."Type" = ''User'' AND rp_conv."UserID" = {{ Context.UserID | sqlString }})
                        OR (rp_conv."Type" = ''Role'' AND EXISTS (
                            SELECT 1 FROM __mj."vwUserRoles" ur_conv
                            WHERE ur_conv."UserID" = {{ Context.UserID | sqlString }} AND ur_conv."RoleID" = rp_conv."RoleID"
                        ))
                    )
              )
              OR (
                  (conv."AdditionalData" LIKE ''%"inheritFolderAccess":true%'' OR conv."AdditionalData" LIKE ''%"inheritFolderAccess": true%'')
                  AND EXISTS (
                      SELECT 1
                      FROM __mj."vwProjects" p_conv
                      WHERE p_conv."ID" = conv."ProjectID"
                        AND (
                            p_conv."OwnerUserID" IS NULL
                            OR p_conv."OwnerUserID" = {{ Context.UserID | sqlString }}
                            OR EXISTS (
                                SELECT 1
                                FROM __mj."vwResourcePermissions" rp_folder
                                WHERE rp_folder."ResourceTypeID" = ''88D0DF27-AF8F-43AC-9EC4-2AC314F49355''
                                  AND LOWER(rp_folder."ResourceRecordID") = LOWER(p_conv."ID"::text)
                                  AND rp_folder."Status" = ''Approved''
                                  AND (
                                      (rp_folder."Type" = ''User'' AND rp_folder."UserID" = {{ Context.UserID | sqlString }})
                                      OR (rp_folder."Type" = ''Role'' AND EXISTS (
                                          SELECT 1 FROM __mj."vwUserRoles" ur_folder
                                          WHERE ur_folder."UserID" = {{ Context.UserID | sqlString }} AND ur_folder."RoleID" = rp_folder."RoleID"
                                      ))
                                  )
                            )
                        )
                  )
              )
          )
      )
      OR (
          conv."AnchorType" IS NOT NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_art_acl
                  INNER JOIN "ReadableArtifacts" ra_conv ON LOWER(ra_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_art_acl."ID" = conv."LinkedEntityID"
                    AND e_art_acl."Name" = ''MJ: Artifacts''
              )
              OR EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_col_acl
                  INNER JOIN "ReadableCollections" rc_conv ON LOWER(rc_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_col_acl."ID" = conv."LinkedEntityID"
                    AND e_col_acl."Name" = ''MJ: Collections''
              )
          )
      )
  )
ORDER BY cd."__mj_CreatedAt" ASC
';
  p_ID := '893FA858-1433-4ED0-8B9C-2347EA318A06';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateQuerySQL'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateQuerySQL"(p_data := jsonb_build_object('SQL', p_SQL, 'ID', p_ID));
  ELSE
    PERFORM __mj."spUpdateQuerySQL"(p_SQL := p_SQL, p_ID := p_ID);
  END IF;
END $mj$;
