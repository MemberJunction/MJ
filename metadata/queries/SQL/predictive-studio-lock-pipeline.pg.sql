-- Predictive Studio publish gate: lock one training pipeline row for the rest of the caller's transaction
-- (PostgreSQL variant of predictive-studio-lock-pipeline.sql).
--
-- A transaction-scoped advisory lock covers a missing pipeline ID (PostgreSQL has no key-range lock),
-- and FOR UPDATE OF row_p NOWAIT row-locks the pipeline row (SQLSTATE 55P03 when held). Evaluating the
-- advisory lock in a MATERIALIZED CTE and referencing it inside a CROSS JOIN LATERAL subquery guarantees
-- the planner runs pg_try_advisory_xact_lock unconditionally before touching MLTrainingPipeline, even when
-- no row matches PipelineID. When another transaction holds the lock, the CASE casts a non-numeric
-- concat() value to integer at execution time so RunQuery reports Success: false and PublishLocks.Acquire
-- rolls back its attempt savepoint and retries with backoff.
WITH lk AS MATERIALIZED (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-ps-lock-pipeline',
      {{ PipelineID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another publish holds the pipeline lock') AS integer) END AS "Held"
)
SELECT p."ID"
FROM lk
CROSS JOIN LATERAL (
  SELECT row_p."ID"
  FROM __mj."MLTrainingPipeline" AS row_p
  WHERE lk."Held" = 1
    AND row_p."ID" = {{ PipelineID | sqlString }}
  FOR UPDATE OF row_p NOWAIT
) AS p
