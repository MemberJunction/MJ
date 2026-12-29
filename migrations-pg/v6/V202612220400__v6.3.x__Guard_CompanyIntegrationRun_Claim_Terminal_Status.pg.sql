-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612220400__v6.3.x__Guard_CompanyIntegrationRun_Claim_Terminal_Status.sql
-- Guards spClaimCompanyIntegrationRun against claiming terminal runs
-- (Status IN ('Success', 'Failed', 'Cancelled')).
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

CREATE OR REPLACE FUNCTION __mj."spClaimCompanyIntegrationRun"(
    IN p_RunID        UUID,
    IN p_OwnerToken   UUID,
    IN p_LeaseMinutes INTEGER
)
RETURNS TABLE("FenceToken" INTEGER, "LeaseExpiresAt" TIMESTAMPTZ) AS
$mjfn$
BEGIN
    -- Single atomic claim: succeeds only if non-terminal and unowned or lease-expired.
    RETURN QUERY
    WITH "claimed" AS (
        UPDATE __mj."CompanyIntegrationRun" AS "cir"
           SET "OwnerToken"     = p_OwnerToken,
               "LeaseExpiresAt" = NOW() + make_interval(mins => p_LeaseMinutes),
               "HeartbeatAt"    = NOW(),
               "FenceToken"     = "cir"."FenceToken" + 1
         WHERE "cir"."ID" = p_RunID
           AND "cir"."Status" NOT IN ('Success', 'Failed', 'Cancelled')
           AND ("cir"."OwnerToken" IS NULL
                OR "cir"."LeaseExpiresAt" IS NULL
                OR "cir"."LeaseExpiresAt" < NOW())
        RETURNING "cir"."FenceToken", "cir"."LeaseExpiresAt"
    )
    -- Zero rows = claim lost or run already terminal; the caller must not proceed.
    SELECT "claimed"."FenceToken", "claimed"."LeaseExpiresAt" FROM "claimed";
END;
$mjfn$ LANGUAGE plpgsql;

DO $$ BEGIN GRANT EXECUTE ON FUNCTION __mj."spClaimCompanyIntegrationRun" TO "cdp_Developer"; EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION __mj."spClaimCompanyIntegrationRun" TO "cdp_Integration"; EXCEPTION WHEN others THEN NULL; END $$;

COMMENT ON FUNCTION __mj."spClaimCompanyIntegrationRun" IS 'Atomically claims ownership of a CompanyIntegrationRun: a SINGLE UPDATE whose WHERE admits only non-terminal runs (Status NOT IN (''Success'', ''Failed'', ''Cancelled'')) that are unowned or whose lease has expired. Sets OwnerToken/LeaseExpiresAt/HeartbeatAt and increments FenceToken (the monotonic fence). Returns the new FenceToken + LeaseExpiresAt; ZERO rows returned = claim lost or run already terminal, and the caller must not execute the run. Never implemented as select-then-update — the single-statement atomicity is the mutual-exclusion guarantee.';
