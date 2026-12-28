-- =============================================================================
-- MemberJunction — Backfill Legacy Enriched senderCandidates Snapshots (R2-M1)
-- =============================================================================
-- Strips any previously persisted non-opaque attributes (DisplayName, Subtitle,
-- MatchedEmail, EntityName, Email, Fields, etc.) from MJ: Inbox Messages.MetadataJSON
-- `senderCandidates` arrays so only opaque `{ EntityID, RecordID }` pairs remain
-- in durable storage (consistent with MJInboxMessageEntityServer on-save sanitization).
-- Idempotent: only updates rows that currently carry non-opaque candidate keys.
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

UPDATE [m]
SET [m].[MetadataJSON] = JSON_MODIFY(
    [m].[MetadataJSON],
    '$.senderCandidates',
    JSON_QUERY(
        COALESCE(
            (
                SELECT
                    JSON_VALUE([c].[value], '$.EntityID') AS [EntityID],
                    JSON_VALUE([c].[value], '$.RecordID') AS [RecordID]
                FROM OPENJSON([m].[MetadataJSON], '$.senderCandidates') AS [c]
                WHERE JSON_VALUE([c].[value], '$.EntityID') IS NOT NULL
                  AND JSON_VALUE([c].[value], '$.RecordID') IS NOT NULL
                FOR JSON PATH
            ),
            N'[]'
        )
    )
)
FROM [${flyway:defaultSchema}].[InboxMessage] [m]
WHERE [m].[MetadataJSON] IS NOT NULL
  AND ISJSON([m].[MetadataJSON]) = 1
  AND JSON_QUERY([m].[MetadataJSON], '$.senderCandidates') IS NOT NULL
  AND EXISTS (
      SELECT 1
      FROM OPENJSON([m].[MetadataJSON], '$.senderCandidates') AS [c]
      WHERE JSON_VALUE([c].[value], '$.DisplayName') IS NOT NULL
         OR JSON_VALUE([c].[value], '$.Subtitle') IS NOT NULL
         OR JSON_VALUE([c].[value], '$.MatchedEmail') IS NOT NULL
         OR JSON_QUERY([c].[value], '$.Fields') IS NOT NULL
         OR JSON_VALUE([c].[value], '$.EntityName') IS NOT NULL
         OR JSON_VALUE([c].[value], '$.Email') IS NOT NULL
  );
GO
