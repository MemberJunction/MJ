-- Predictive Studio publish gate: lock one model row and read its current Status
-- (PostgreSQL variant of predictive-studio-lock-model.sql).
--
-- Transaction-scoped advisory lock + FOR UPDATE OF m NOWAIT serializes transitions on this model
-- and fails immediately when another transaction holds the lock so PublishLocks.Acquire retries.
SELECT m."Status"
FROM (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-ps-lock-model',
      {{ ModelID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another transition holds the model lock') AS integer) END AS "Held"
) AS lk
INNER JOIN __mj."MLModel" AS m
  ON lk."Held" = 1 AND m."ID" = {{ ModelID | sqlString }}
FOR UPDATE OF m NOWAIT
