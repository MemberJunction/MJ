-- Feature Pipelines write path: lock the open Pipeline Feature Values of one record for the rest of the caller's
-- transaction (PostgreSQL variant of predictive-studio-lock-open-pipeline-feature-values.sql; D5-28, D5-40, D5-65).
--
-- PostgreSQL has no key-range lock, so a feature with no open row yet is covered by a transaction-scoped advisory
-- lock on the record's identity (Record Process, entity, record), taken first: pg_try_advisory_xact_lock never waits,
-- and when another transaction holds it the CASE casts a non-numeric text to integer, which raises an error at once
-- (the text names the lock). Then FOR UPDATE NOWAIT row-locks the open rows (SQLSTATE 55P03 when another transaction
-- holds one), so a writer that does not take this Query cannot change them either. RunQuery reports either error as
-- Success: false, and FeatureValueLocks retries with backoff for up to 30 s before the record fails with
-- FeatureValueLockTimeoutError. The open rows are read in a LATERAL subquery that references the lock, so the lock is
-- always evaluated first, even when the record has no open row. Taken before the Human lock, never after it.
-- Returns one row per open row (every pipeline version), as the SQL Server Query does.
-- The text goes through concat(), which is STABLE, so the cast runs only in that branch at execution time; a bare
-- literal would be cast (and raise) when the statement is planned.
SELECT fv."ID", fv."FeatureName", fv."PipelineVersion"
FROM (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-feature-value-pipeline',
      {{ RecordProcessID | sqlString }}, {{ EntityID | sqlString }}, {{ RecordID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another write holds the open Pipeline Feature Values of this record') AS integer) END AS "Held"
) AS lk
CROSS JOIN LATERAL (
  SELECT v."ID", v."FeatureName", v."PipelineVersion"
  FROM __mj."FeatureValue" AS v
  WHERE lk."Held" = 1
    AND v."EffectiveTo" IS NULL AND v."Source" = 'Pipeline' AND v."Role" = 'Champion'
    AND v."RecordProcessID" = {{ RecordProcessID | sqlString }}
    AND v."EntityID" = {{ EntityID | sqlString }}
    AND v."RecordID" = {{ RecordID | sqlString }}
    AND v."FeatureName" IN {{ FeatureNames | sqlIn }}
  FOR UPDATE OF v NOWAIT
) AS fv
