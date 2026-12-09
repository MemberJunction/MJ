-- Predictive Studio registry check, finding (a) (PostgreSQL variant): Published models with a Delivery and no applied publish/rollback/adopt record.
SELECT m."ID" AS "ModelID", m."PipelineID"
FROM __mj."MLModel" AS m
WHERE m."Status" = 'Published'
  AND m."Delivery" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM __mj."MLModelPublishRecord" AS r
    WHERE r."ModelID" = m."ID" AND r."Kind" = 'publish' AND r."Purpose" IN ('publish', 'rollback', 'adopt')
  )
