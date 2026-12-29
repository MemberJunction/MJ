-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612181850__v6.3.x__TaskGraph_Record_Raise_Failure.sql
-- Bounded raises for a workflow's Human steps (#7921): see the T-SQL file for the reasoning.
--
-- The split converter reports both routines as needs-hand, so they are hand-finished here in the idiom
-- of V202609191819 and V202611182100 (positional RETURNS TABLE("AffectedRows"), one guarded UPDATE,
-- GET DIAGNOSTICS, NOW() as the one clock):
--   * spTaskGraphRecordRaiseFailure (new): DATEADD(MILLISECOND, @d, SYSDATETIMEOFFSET()) becomes
--     NOW() + make_interval(secs => p_DelayMilliseconds / 1000.0), which is also NULL for a NULL delay.
--   * spTaskGraphMarkHumanNotified (replaced): signature and return type are unchanged, so
--     CREATE OR REPLACE replaces it in place.
-- No schema change, so there is no CodeGen output.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* Record that a Human step's request could not be raised. A NULL delay means there is no next attempt: */
/* the step is Failed with the reason. Guarded on the attempt count the caller read, so two instances */
/* that both failed the same attempt count it once. */
CREATE OR REPLACE FUNCTION __mj."spTaskGraphRecordRaiseFailure"(
    IN p_TaskID               UUID,
    IN p_ExpectedAttemptCount INTEGER,
    IN p_DelayMilliseconds    INTEGER,
    IN p_ErrorMessage         TEXT
)
RETURNS TABLE("AffectedRows" INTEGER) AS
$mjfn$
DECLARE
    _v_row_count INTEGER;
BEGIN
    UPDATE __mj."Task" AS "t"
       SET "AttemptCount"  = "t"."AttemptCount" + 1,
           "ErrorMessage"  = p_ErrorMessage,
           "Status"        = CASE WHEN p_DelayMilliseconds IS NULL THEN 'Failed' ELSE "t"."Status" END,
           "CompletedAt"   = CASE WHEN p_DelayMilliseconds IS NULL THEN NOW() ELSE "t"."CompletedAt" END,
           "NextAttemptAt" = NOW() + make_interval(secs => p_DelayMilliseconds / 1000.0)
     WHERE "t"."ID" = p_TaskID
       AND "t"."Status" = 'Pending'
       AND "t"."ClaimedBy" IS NULL
       AND "t"."AttemptCount" = p_ExpectedAttemptCount;
    GET DIAGNOSTICS _v_row_count = ROW_COUNT;
    RETURN QUERY SELECT _v_row_count;
END;
$mjfn$ LANGUAGE plpgsql;

/* Mark a human task as notified, once, and clear what earlier failed raises left on the step. */
CREATE OR REPLACE FUNCTION __mj."spTaskGraphMarkHumanNotified"(
    IN p_TaskID UUID,
    IN p_Marker VARCHAR(100)
)
RETURNS TABLE("AffectedRows" INTEGER) AS
$mjfn$
DECLARE
    _v_row_count INTEGER;
BEGIN
    UPDATE __mj."Task" AS "t"
       SET "ClaimedBy"     = p_Marker,
           "AttemptCount"  = 0,
           "NextAttemptAt" = NULL,
           "ErrorMessage"  = NULL
     WHERE "t"."ID" = p_TaskID
       AND "t"."Status" = 'Pending'
       AND "t"."ClaimedBy" IS NULL;
    GET DIAGNOSTICS _v_row_count = ROW_COUNT;
    RETURN QUERY SELECT _v_row_count;
END;
$mjfn$ LANGUAGE plpgsql;

DO $$
DECLARE
    _fn   TEXT;
    _role TEXT;
BEGIN
  FOREACH _fn IN ARRAY ARRAY['spTaskGraphRecordRaiseFailure', 'spTaskGraphMarkHumanNotified']
  LOOP
    FOREACH _role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration']
    LOOP
      BEGIN
        EXECUTE format('GRANT EXECUTE ON FUNCTION __mj.%I TO %I', _fn, _role);
      EXCEPTION WHEN undefined_object THEN
        RAISE NOTICE 'Skipping GRANT EXECUTE ON __mj.% TO %: role does not exist on this install', _fn, _role;
      END;
    END LOOP;
  END LOOP;
END $$;
