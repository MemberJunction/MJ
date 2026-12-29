-- Predictive Studio: allocate the next model version of one training pipeline
-- (PostgreSQL variant of predictive-studio-next-model-version.sql).
--
-- Runs inside the caller's transaction after holding the pipeline lock (Predictive Studio: Lock
-- Pipeline For Publish), which serializes version allocation for the pipeline. Always returns one row.
SELECT COALESCE(MAX("Version"), 0) + 1 AS "NextVersion"
FROM __mj."MLModel"
WHERE "PipelineID" = {{ PipelineID | sqlString }}
