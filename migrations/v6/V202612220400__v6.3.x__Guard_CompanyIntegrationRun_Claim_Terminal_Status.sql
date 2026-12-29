-- =============================================================================
-- Guard spClaimCompanyIntegrationRun against claiming terminal runs
-- =============================================================================
-- spClaimCompanyIntegrationRun atomically claims ownership of a
-- CompanyIntegrationRun only when the run is non-terminal (Status NOT IN
-- ('Success', 'Failed', 'Cancelled')) and either unowned or lease-expired.
-- =============================================================================

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spClaimCompanyIntegrationRun]
    @RunID        UNIQUEIDENTIFIER,
    @OwnerToken   UNIQUEIDENTIFIER,
    @LeaseMinutes INT
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Claimed TABLE (FenceToken INT, LeaseExpiresAt DATETIMEOFFSET);

    -- Single atomic claim: succeeds only if non-terminal and unowned or lease-expired.
    -- OUTPUT INTO (not bare OUTPUT) because the table has an update trigger.
    UPDATE [${flyway:defaultSchema}].[CompanyIntegrationRun]
       SET OwnerToken     = @OwnerToken,
           LeaseExpiresAt = DATEADD(MINUTE, @LeaseMinutes, SYSDATETIMEOFFSET()),
           HeartbeatAt    = SYSDATETIMEOFFSET(),
           FenceToken     = FenceToken + 1
    OUTPUT INSERTED.FenceToken, INSERTED.LeaseExpiresAt INTO @Claimed
     WHERE ID = @RunID
       AND Status NOT IN ('Success', 'Failed', 'Cancelled')
       AND (OwnerToken IS NULL OR LeaseExpiresAt IS NULL OR LeaseExpiresAt < SYSDATETIMEOFFSET());

    -- Zero rows = claim lost or run already terminal; the caller must not proceed.
    SELECT FenceToken, LeaseExpiresAt FROM @Claimed;
END;
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spClaimCompanyIntegrationRun] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spClaimCompanyIntegrationRun] TO [cdp_Integration];
GO

EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Atomically claims ownership of a CompanyIntegrationRun: a SINGLE UPDATE whose WHERE admits only non-terminal runs (Status NOT IN (''Success'', ''Failed'', ''Cancelled'')) that are unowned or whose lease has expired. Sets OwnerToken/LeaseExpiresAt/HeartbeatAt and increments FenceToken (the monotonic fence). Returns the new FenceToken + LeaseExpiresAt; ZERO rows returned = claim lost or run already terminal, and the caller must not execute the run. Never implemented as select-then-update — the single-statement atomicity is the mutual-exclusion guarantee.',
    @level0type = N'SCHEMA',    @level0name = N'${flyway:defaultSchema}',
    @level1type = N'PROCEDURE', @level1name = N'spClaimCompanyIntegrationRun';
GO
