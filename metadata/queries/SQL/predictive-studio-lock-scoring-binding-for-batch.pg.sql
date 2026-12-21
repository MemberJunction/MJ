-- Predictive Studio scoring: lock one scoring binding row for a scoring batch and read its current Status
-- (PostgreSQL variant of predictive-studio-lock-scoring-binding-for-batch.sql).
--
-- FOR SHARE holds a shared row lock until the batch commits or rolls back: concurrent scoring runs of
-- one binding do not block each other, while ScoringBindings.Withdraw (which updates Status) waits for
-- every in-flight batch to commit before clearing written rows.
SELECT b."Status"
FROM __mj."MLModelScoringBinding" AS b
WHERE b."ID" = {{ BindingID | sqlString }}
FOR SHARE
