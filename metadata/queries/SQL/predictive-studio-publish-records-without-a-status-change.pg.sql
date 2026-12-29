-- Predictive Studio registry check, findings (b) and (h) (PostgreSQL variant): newest applied publish/rollback/adopt record whose model is missing or neither Published nor Archived.
SELECT r."ID" AS "PublishRecordID", r."ModelID", r."TrainingRunID", r."Purpose", m."Status" AS "ModelStatus", m."PipelineID"
FROM __mj."MLModelPublishRecord" AS r
LEFT JOIN __mj."MLModel" AS m ON m."ID" = r."ModelID"
WHERE r."Kind" = 'publish'
  AND r."Purpose" IN ('publish', 'rollback', 'adopt')
  AND (m."ID" IS NULL OR m."Status" NOT IN ('Published', 'Archived'))
  AND (r."ModelID" IS NULL OR r."RecordedAt" = (
    SELECT MAX(r2."RecordedAt") FROM __mj."MLModelPublishRecord" AS r2
    WHERE r2."ModelID" = r."ModelID" AND r2."Kind" = 'publish' AND r2."Purpose" IN ('publish', 'rollback', 'adopt')
  ))
