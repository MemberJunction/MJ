-- Feature Pipelines: lock one Record Process's re-derivation lease for the rest of the caller's transaction
-- (PostgreSQL variant of predictive-studio-lock-rederivation-lease.sql; D5-41, D5-44, D5-65).
--
-- A transaction-scoped advisory lock on the Record Process covers a process with no lease row yet (PostgreSQL has no
-- key-range lock): pg_try_advisory_xact_lock never waits, and when another transaction holds it the CASE casts a
-- non-numeric text to integer, which raises an error at once. FOR UPDATE NOWAIT then row-locks the lease row
-- (SQLSTATE 55P03 when held). RunQuery reports either as Success: false and the caller retries with backoff. Always one
-- row: DbNow (clock_timestamp(), the database clock every lease time is written and compared on, D5-44) and the
-- lease columns, null when the process has no lease row.
-- The text goes through concat(), which is STABLE, so the cast runs only in that branch at execution time; a bare
-- literal would be cast (and raise) when the statement is planned.
SELECT lk."DbNow", l."ID", l."ProcessRunID", l."AcquiredAt", l."RenewedAt", l."ReleasedAt"
FROM (
  SELECT clock_timestamp() AS "DbNow",
    CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-feature-pipeline-rederivation-lease',
        {{ RecordProcessID | sqlString }})), 0))
      THEN 1 ELSE CAST(concat('lock_not_available: another run holds the re-derivation lease lock of this Record Process') AS integer) END AS "Held"
) AS lk
LEFT JOIN LATERAL (
  SELECT r."ID", r."ProcessRunID", r."AcquiredAt", r."RenewedAt", r."ReleasedAt"
  FROM __mj."FeaturePipelineRederivationLease" AS r
  WHERE lk."Held" = 1 AND r."RecordProcessID" = {{ RecordProcessID | sqlString }}
  FOR UPDATE OF r NOWAIT
) AS l ON true
