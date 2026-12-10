-- PostgreSQL variant: Get Conversation Artifacts Map — basic artifact info for a conversation, without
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
  AND cda."Direction" = 'Output'
  AND (
      conv."UserID" = {{ Context.UserID | sqlString }}
      OR (
          conv."AnchorType" IS NULL
          AND (
              EXISTS (
                  SELECT 1
                  FROM __mj."vwResourcePermissions" rp_conv
                  WHERE rp_conv."ResourceTypeID" = '81D4BC3D-9FEB-EF11-B01A-286B35C04427'
                    AND LOWER(rp_conv."ResourceRecordID") = LOWER(conv."ID"::text)
                    AND rp_conv."Status" = 'Approved'
                    AND (
                        (rp_conv."Type" = 'User' AND rp_conv."UserID" = {{ Context.UserID | sqlString }})
                        OR (rp_conv."Type" = 'Role' AND EXISTS (
                            SELECT 1 FROM __mj."vwUserRoles" ur_conv
                            WHERE ur_conv."UserID" = {{ Context.UserID | sqlString }} AND ur_conv."RoleID" = rp_conv."RoleID"
                        ))
                    )
              )
              OR (
                  (conv."AdditionalData" LIKE '%"inheritFolderAccess":true%' OR conv."AdditionalData" LIKE '%"inheritFolderAccess": true%')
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
                                WHERE rp_folder."ResourceTypeID" = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355'
                                  AND LOWER(rp_folder."ResourceRecordID") = LOWER(p_conv."ID"::text)
                                  AND rp_folder."Status" = 'Approved'
                                  AND (
                                      (rp_folder."Type" = 'User' AND rp_folder."UserID" = {{ Context.UserID | sqlString }})
                                      OR (rp_folder."Type" = 'Role' AND EXISTS (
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
                    AND e_art_acl."Name" = 'MJ: Artifacts'
              )
              OR EXISTS (
                  SELECT 1
                  FROM __mj."vwEntities" e_col_acl
                  INNER JOIN "ReadableCollections" rc_conv ON LOWER(rc_conv."ID"::text) = LOWER(conv."LinkedRecordID")
                  WHERE e_col_acl."ID" = conv."LinkedEntityID"
                    AND e_col_acl."Name" = 'MJ: Collections'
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
