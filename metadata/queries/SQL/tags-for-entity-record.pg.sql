-- PostgreSQL variant: Tags For Entity Record
-- Mirrors tags-for-entity-record.sql. Differences:
--   * View, column, and alias names double-quoted, since PG folds unquoted names to lower case.
--   * recordID matches the value as given, in lower case, or in upper case. PG compares text
--     case-sensitively, so this lets a UUID in either case find the record and still use the
--     RecordID index. entityName, and a record key that is not a UUID, must be in the stored case.
SELECT
    t."ID" AS "TagID",
    t."Name" AS "TagName",
    t."DisplayName" AS "TagDisplayName",
    t."Description" AS "TagDescription",
    t."ParentID" AS "TagParentID",
    tp."DisplayName" AS "ParentTagDisplayName",
    ti."Weight",
    ti."RecordID",
    ti."__mj_CreatedAt" AS "TaggedAt"
FROM
    __mj."vwTaggedItems" ti
    INNER JOIN __mj."vwTags" t ON ti."TagID" = t."ID"
    LEFT JOIN __mj."vwTags" tp ON t."ParentID" = tp."ID"
WHERE
    ti."Entity" = {{ entityName | sqlString }}
    AND ti."RecordID" IN (
        {{ recordID | sqlString }},
        LOWER({{ recordID | sqlString }}),
        UPPER({{ recordID | sqlString }})
    )
    AND t."Status" = 'Active'
