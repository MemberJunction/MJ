-- PostgreSQL variant: Entity Records By Tag
-- Mirrors entity-records-by-tag.sql. Differences:
--   * View, column, and alias names double-quoted, since PG folds unquoted names to lower case.
SELECT
    ti."RecordID",
    ti."Weight",
    ti."__mj_CreatedAt" AS "TaggedAt"
FROM
    __mj."vwTaggedItems" ti
    INNER JOIN __mj."vwTags" t ON ti."TagID" = t."ID"
WHERE
    ti."Entity" = {{ entityName | sqlString }}
    AND t."DisplayName" = {{ tagName | sqlString }}
    AND t."Status" = 'Active'
