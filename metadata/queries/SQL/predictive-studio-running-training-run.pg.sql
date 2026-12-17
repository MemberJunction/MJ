-- Predictive Studio auto-train: the training run of one pipeline that is in flight now, if any
-- (PostgreSQL variant of predictive-studio-running-training-run.sql).
SELECT "ID", "StartedAt"
FROM __mj."MLTrainingRun"
WHERE "PipelineID" = {{ PipelineID | sqlString }}
  AND "Status" = 'Running'
  AND "StartedAt" > ({{ StartedAfter | sqlString }})::timestamptz
ORDER BY "StartedAt" DESC
LIMIT 1
