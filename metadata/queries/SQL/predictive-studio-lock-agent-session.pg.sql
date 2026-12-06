-- Predictive Studio agent: lock one Model Development Agent session for the rest of the caller's transaction
-- (PostgreSQL variant of predictive-studio-lock-agent-session.sql; D5-38, D5-65).
--
-- FOR UPDATE NOWAIT holds a row lock on the session's first run row until commit or rollback, so two runs continuing
-- one session check for a live sibling one after the other. NOWAIT never waits: a held lock raises SQLSTATE 55P03
-- (lock_not_available) at once, which RunQuery reports as Success: false, and the caller retries with backoff
-- (PublishLocks.Acquire). The session row always exists (it is the run the caller continues), so no range lock is
-- needed. Returns the row with the database clock, DbNow (clock_timestamp(), the statement's real time like SQL
-- Server's SYSUTCDATETIME(), never the transaction's start), which liveness is measured on (D5-43).
SELECT "ID", clock_timestamp() AS "DbNow"
FROM __mj."AIAgentRun"
WHERE "ID" = {{ SessionRunID | sqlString }}
FOR UPDATE NOWAIT
