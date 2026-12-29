-- Feature Pipelines write path: lock the open Human Feature Values of one record for the rest of the caller's
-- transaction (PostgreSQL variant of predictive-studio-lock-open-human-feature-values.sql; D5-28, D5-40, D5-65).
--
-- As the Pipeline variant: a transaction-scoped advisory lock on the record's Human identity (Record Process, or with
-- none the scoring binding it overrides; entity; record) covers a feature with no open Human row, and raises an error
-- at once when another transaction holds it; FOR UPDATE NOWAIT row-locks the open Human rows (SQLSTATE 55P03 when
-- held). RunQuery reports either as Success: false, and FeatureValueLocks retries with backoff for up to 30 s before
-- failing with FeatureValueLockTimeoutError. Taken after the Pipeline lock. Returns one row per open Human row.
-- The text goes through concat(), which is STABLE, so the cast runs only in that branch at execution time; a bare
-- literal would be cast (and raise) when the statement is planned.
SELECT fv."ID", fv."FeatureName"
FROM (
  SELECT CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-feature-value-human',
{% if RecordProcessID %}
      {{ RecordProcessID | sqlString }}, '',
{% else %}
      '', {{ MLModelScoringBindingID | sqlString }},
{% endif %}
      {{ EntityID | sqlString }}, {{ RecordID | sqlString }})), 0))
    THEN 1 ELSE CAST(concat('lock_not_available: another write holds the open Human Feature Values of this record') AS integer) END AS "Held"
) AS lk
CROSS JOIN LATERAL (
  SELECT v."ID", v."FeatureName"
  FROM __mj."FeatureValue" AS v
  WHERE lk."Held" = 1
    AND v."EffectiveTo" IS NULL AND v."Source" = 'Human' AND v."Role" = 'Champion'
{% if RecordProcessID %}
    AND v."RecordProcessID" = {{ RecordProcessID | sqlString }} AND v."MLModelScoringBindingID" IS NULL
{% else %}
    AND v."RecordProcessID" IS NULL AND v."MLModelScoringBindingID" = {{ MLModelScoringBindingID | sqlString }}
{% endif %}
    AND v."EntityID" = {{ EntityID | sqlString }}
    AND v."RecordID" = {{ RecordID | sqlString }}
    AND v."FeatureName" IN {{ FeatureNames | sqlIn }}
  FOR UPDATE OF v NOWAIT
) AS fv
