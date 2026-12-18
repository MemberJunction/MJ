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

IF EXISTS (
    SELECT 1
      FROM sys.extended_properties ep
      INNER JOIN sys.objects o ON o.object_id = ep.major_id
      INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
     WHERE ep.class = 1
       AND ep.minor_id = 0
       AND ep.name = N'MS_Description'
       AND s.name = N'${flyway:defaultSchema}'
       AND o.name = N'spAcquireScheduledJobLock'
)
    EXEC sp_updateextendedproperty
        @name = N'MS_Description',
        @value = N'Atomically acquires a lock on a ScheduledJob row if the row is currently unlocked (LockToken IS NULL) OR if the existing lock is stale (ExpectedCompletionAt < now), and—when @DueBefore is supplied—only if NextRunAt IS NOT NULL AND NextRunAt <= @DueBefore. Scheduled dispatches pass evalTime + DUE_TOLERANCE_MS so a stale instance cannot re-run a slot another instance already advanced; manual runs and lock cleanup pass NULL. Returns Acquired = 1 if the row was updated, 0 otherwise. Called by ScheduledJobEngine.tryAcquireLock.',
        @level0type = N'SCHEMA',    @level0name = N'${flyway:defaultSchema}',
        @level1type = N'PROCEDURE', @level1name = N'spAcquireScheduledJobLock';
ELSE
    EXEC sp_addextendedproperty
        @name = N'MS_Description',
        @value = N'Atomically acquires a lock on a ScheduledJob row if the row is currently unlocked (LockToken IS NULL) OR if the existing lock is stale (ExpectedCompletionAt < now), and—when @DueBefore is supplied—only if NextRunAt IS NOT NULL AND NextRunAt <= @DueBefore. Scheduled dispatches pass evalTime + DUE_TOLERANCE_MS so a stale instance cannot re-run a slot another instance already advanced; manual runs and lock cleanup pass NULL. Returns Acquired = 1 if the row was updated, 0 otherwise. Called by ScheduledJobEngine.tryAcquireLock.',
        @level0type = N'SCHEMA',    @level0name = N'${flyway:defaultSchema}',
        @level1type = N'PROCEDURE', @level1name = N'spAcquireScheduledJobLock';
GO
