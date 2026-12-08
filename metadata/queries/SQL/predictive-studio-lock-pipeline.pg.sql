-- Predictive Studio publish gate: lock one training pipeline row for the rest of the caller's transaction
-- (PostgreSQL variant of predictive-studio-lock-pipeline.sql).
--
-- A transaction-scoped advisory lock covers a missing pipeline ID (PostgreSQL has no key-range lock),
-- and FOR UPDATE OF p NOWAIT row-locks the pipeline row (SQLSTATE 55P03 when held). When another
-- transaction holds the advisory lock, the CASE casts a non-numeric concat() value to integer at
-- execution time so RunQuery reports Success: false and PublishLocks.Acquire retries with backoff.
SELECT p."ID"
FROM (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-ps-lock-pipeline',
      {{ PipelineID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another publish holds the pipeline lock') AS integer) END AS "Held"
) AS lk
INNER JOIN __mj."MLTrainingPipeline" AS p
  ON lk."Held" = 1 AND p."ID" = {{ PipelineID | sqlString }}
FOR UPDATE OF p NOWAIT
