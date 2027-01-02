-- Get Conversation Complete - Single optimized query for conversation loading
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
    SELECT a_root.ID, 0 AS Depth
    FROM [__mj].[vwArtifacts] a_root
    WHERE (a_root.DelegateEntityID IS NULL OR a_root.DelegateRecordID IS NULL)
      AND (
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

    UNION ALL

    SELECT child_art.ID, ra.Depth + 1 AS Depth
    FROM [__mj].[vwArtifacts] child_art
    INNER JOIN [__mj].[vwEntities] e_del ON child_art.DelegateEntityID = e_del.ID AND e_del.Name = 'MJ: Artifacts'
    INNER JOIN ReadableArtifacts ra ON LOWER(CAST(ra.ID AS NVARCHAR(36))) = LOWER(child_art.DelegateRecordID)
    WHERE ra.Depth < 8
      AND child_art.DelegateRecordID IS NOT NULL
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
          AND ar.UserID = {{ Context.UserID | sqlString }}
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
          AND cda.Direction = 'Output'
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
      (
          conv.UserID = {{ Context.UserID | sqlString }}
          AND conv.UserID <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND NOT (
              conv.AnchorType IS NOT NULL
              AND conv.LinkedEntityID IS NOT NULL
              AND conv.LinkedRecordID IS NOT NULL
              AND EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_anc
                  WHERE e_anc.ID = conv.LinkedEntityID
                    AND e_anc.Name IN (N'MJ: Artifacts', N'MJ: Collections')
              )
          )
      )
      OR (
          (conv.AnchorType IS NULL OR conv.LinkedEntityID IS NULL OR conv.LinkedRecordID IS NULL)
          AND (conv.TypeID IS NULL OR conv.TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
          AND (
              EXISTS (
                  SELECT 1
                  FROM [__mj].[vwResourcePermissions] rp_conv
                  WHERE rp_conv.ResourceTypeID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427'
                    AND LOWER(rp_conv.ResourceRecordID) = LOWER(CAST(conv.ID AS NVARCHAR(36)))
                    AND rp_conv.Status = 'Approved'
                    AND (rp_conv.StartSharingAt IS NULL OR rp_conv.StartSharingAt <= GETUTCDATE())
                    AND (rp_conv.EndSharingAt IS NULL OR rp_conv.EndSharingAt > GETUTCDATE())
                    AND (
                        (rp_conv.Type = 'User' AND rp_conv.UserID = {{ Context.UserID | sqlString }})
                        OR (rp_conv.Type = 'Role' AND EXISTS (
                            SELECT 1 FROM [__mj].[vwUserRoles] ur_conv
                            WHERE ur_conv.UserID = {{ Context.UserID | sqlString }} AND ur_conv.RoleID = rp_conv.RoleID
                        ))
                    )
              )
              OR (
                  conv.ParentID IS NULL
                  AND conv.ProjectID IS NOT NULL
                  AND (LOWER(conv.AdditionalData) LIKE '%"inheritfolderaccess":true%' OR LOWER(conv.AdditionalData) LIKE '%"inheritfolderaccess": true%')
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
                                WHERE rp_folder.ResourceTypeID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355'
                                  AND LOWER(rp_folder.ResourceRecordID) = LOWER(CAST(p_conv.ID AS NVARCHAR(36)))
                                  AND rp_folder.Status = 'Approved'
                                  AND (rp_folder.StartSharingAt IS NULL OR rp_folder.StartSharingAt <= GETUTCDATE())
                                  AND (rp_folder.EndSharingAt IS NULL OR rp_folder.EndSharingAt > GETUTCDATE())
                                  AND (
                                      (rp_folder.Type = 'User' AND rp_folder.UserID = {{ Context.UserID | sqlString }})
                                      OR (rp_folder.Type = 'Role' AND EXISTS (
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
                    AND e_art_acl.Name = 'MJ: Artifacts'
              )
              OR EXISTS (
                  SELECT 1
                  FROM [__mj].[vwEntities] e_col_acl
                  INNER JOIN ReadableCollections rc_conv ON LOWER(CAST(rc_conv.ID AS NVARCHAR(36))) = LOWER(conv.LinkedRecordID)
                  WHERE e_col_acl.ID = conv.LinkedEntityID
                    AND e_col_acl.Name = 'MJ: Collections'
              )
          )
      )
  )
ORDER BY cd.__mj_CreatedAt ASC
