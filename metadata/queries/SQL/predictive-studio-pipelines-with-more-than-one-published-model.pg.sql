-- Predictive Studio registry check, finding (a) (PostgreSQL variant): every pipeline with more than one Published model.
SELECT "PipelineID", COUNT(*)::integer AS "Published"
FROM __mj."MLModel"
WHERE "Status" = 'Published'
GROUP BY "PipelineID"
HAVING COUNT(*) > 1
