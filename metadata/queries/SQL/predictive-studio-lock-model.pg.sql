-- Predictive Studio publish gate: lock one model row and read its current Status
-- (PostgreSQL variant of predictive-studio-lock-model.sql).
--
-- Evaluating the transaction-scoped advisory lock in a MATERIALIZED CTE and referencing it inside a
-- CROSS JOIN LATERAL subquery guarantees the planner runs pg_try_advisory_xact_lock unconditionally
-- before touching MLModel (even when no row matches ModelID), and FOR UPDATE OF row_m NOWAIT row-locks
-- the model row (SQLSTATE 55P03 when held). When another transaction holds the lock, RunQuery reports
-- Success: false and PublishLocks.Acquire rolls back its attempt savepoint and retries with backoff.
WITH lk AS MATERIALIZED (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-ps-lock-model',
      {{ ModelID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another transition holds the model lock') AS integer) END AS "Held"
)
SELECT m."Status"
FROM lk
CROSS JOIN LATERAL (
  SELECT row_m."Status"
  FROM __mj."MLModel" AS row_m
  WHERE lk."Held" = 1
    AND row_m."ID" = {{ ModelID | sqlString }}
  FOR UPDATE OF row_m NOWAIT
) AS m
