-- =====================================================
-- Scheduling engine: atomic due-time guard on spAcquireScheduledJobLock
-- =====================================================
-- Adds an optional @DueBefore parameter to spAcquireScheduledJobLock so scheduled
-- dispatches only acquire a lock when the database row's NextRunAt is still due
-- (NextRunAt IS NOT NULL AND NextRunAt <= @DueBefore). Manual runs and stale-lock
-- cleanup pass @DueBefore = NULL to bypass the due-time check.

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spAcquireScheduledJobLock]
    @JobID                  UNIQUEIDENTIFIER,
    @Token                  UNIQUEIDENTIFIER,
    @Instance               NVARCHAR(255),
    @ExpectedCompletionAt   DATETIMEOFFSET,
    @DueBefore              DATETIMEOFFSET = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
    DECLARE @RowsAffected INT;

    UPDATE [${flyway:defaultSchema}].[ScheduledJob]
       SET LockToken            = @Token,
           LockedAt             = @Now,
           LockedByInstance     = @Instance,
           ExpectedCompletionAt = @ExpectedCompletionAt
     WHERE ID = @JobID
       AND (LockToken IS NULL
            OR ExpectedCompletionAt IS NULL
            OR ExpectedCompletionAt < @Now)
       AND (@DueBefore IS NULL
            OR (NextRunAt IS NOT NULL AND NextRunAt <= @DueBefore));

    SET @RowsAffected = @@ROWCOUNT;
    SELECT @RowsAffected AS Acquired;
END;
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spAcquireScheduledJobLock] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spAcquireScheduledJobLock] TO [cdp_Integration];
GO
