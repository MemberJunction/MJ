-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612172030__v6.3.x__Scheduling_AcquireLock_DueBefore_Guard.sql
-- Hand-authored PostgreSQL counterpart for CREATE OR ALTER PROCEDURE spAcquireScheduledJobLock.
-- Drops the previous 4-argument overload to avoid PostgreSQL overload ambiguity
-- and recreates spAcquireScheduledJobLock with an optional p_DueBefore parameter
-- so scheduled dispatches only acquire a lock when the database row's NextRunAt
-- is still due. Manual runs and stale-lock cleanup pass NULL.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

DROP FUNCTION IF EXISTS __mj."spAcquireScheduledJobLock"(UUID, UUID, VARCHAR, TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION __mj."spAcquireScheduledJobLock"(
    p_JobID                UUID,
    p_Token                UUID,
    p_Instance             VARCHAR(255),
    p_ExpectedCompletionAt TIMESTAMPTZ,
    p_DueBefore            TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE("Acquired" INTEGER) AS
$$
DECLARE
    _v_now        TIMESTAMPTZ := NOW();
    _v_row_count  INTEGER;
BEGIN
    UPDATE __mj."ScheduledJob"
       SET "LockToken"            = p_Token,
           "LockedAt"             = _v_now,
           "LockedByInstance"     = p_Instance,
           "ExpectedCompletionAt" = p_ExpectedCompletionAt
     WHERE "ID" = p_JobID
       AND ("LockToken" IS NULL
            OR "ExpectedCompletionAt" IS NULL
            OR "ExpectedCompletionAt" < _v_now)
       AND (p_DueBefore IS NULL
            OR ("NextRunAt" IS NOT NULL AND "NextRunAt" <= p_DueBefore));

    GET DIAGNOSTICS _v_row_count = ROW_COUNT;
    RETURN QUERY SELECT _v_row_count;
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
    GRANT EXECUTE ON FUNCTION __mj."spAcquireScheduledJobLock"(UUID, UUID, VARCHAR, TIMESTAMPTZ, TIMESTAMPTZ)
        TO "cdp_Developer", "cdp_Integration";
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
