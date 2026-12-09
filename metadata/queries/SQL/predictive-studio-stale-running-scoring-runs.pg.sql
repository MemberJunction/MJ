-- Predictive Studio registry check, finding (e) (PostgreSQL variant): scoring runs still running that started before StartedBefore.
SELECT "ID", "StartedAt"
FROM __mj."MLScoringRun"
WHERE "Status" = 'running' AND "StartedAt" < ({{ StartedBefore | sqlDate }})::timestamptz
