-- Predictive Studio agent: lock one Model Development Agent session for the rest of the caller's transaction
-- (PostgreSQL variant of predictive-studio-lock-agent-session.sql; D5-38, D5-65).
--
-- A transaction-scoped advisory lock on SessionRunID holds an exclusive lock for the session until commit or
-- rollback without needing FOR UPDATE on the outer-joined vwAIAgentRuns view (which PostgreSQL forbids) and
-- without querying the RLS-protected AIAgentRun base table directly (forbidden by RenderPipeline under
-- default-on native DB RLS). pg_try_advisory_xact_lock never waits: when another transaction holds it, the
-- CASE casts a non-numeric concat() result to integer, raising at runtime so RunQuery reports Success: false
-- and the caller retries with backoff (PublishLocks.Acquire). Returns the row with the database clock, DbNow
-- (clock_timestamp(), the statement's real time like SQL Server's SYSUTCDATETIME(), never transaction start).
SELECT r."ID", lk."DbNow"
FROM (
  SELECT clock_timestamp() AS "DbNow",
    CASE WHEN pg_try_advisory_xact_lock(hashtextextended(lower(concat_ws('|', 'mj-agent-session-lock',
        {{ SessionRunID | sqlString }})), 0))
      THEN 1 ELSE CAST(concat('lock_not_available: another run holds the session lock') AS integer) END AS "Held"
) AS lk
INNER JOIN __mj."vwAIAgentRuns" AS r
  ON lk."Held" = 1 AND r."ID" = {{ SessionRunID | sqlString }}
