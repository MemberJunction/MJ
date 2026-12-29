-- =====================================================================================================
-- Bounded raises for a workflow's Human steps (#7921).
--
-- Reaching a Human step raises an inbox request for a person. When that request could not be saved,
-- nothing was written to the step, so the next poll found the step exactly as before and tried again:
-- with a lasting fault, every few seconds, for as long as the fault lasted.
--
-- The step already has the columns a bounded retry needs (Task.AttemptCount, Task.NextAttemptAt), but
-- spTaskGraphScheduleRetry is guarded on the caller's claim, and a Human step is never claimed.
--
--   * spTaskGraphRecordRaiseFailure (new)     — a failed raise, recorded as a later attempt or as final.
--   * spTaskGraphMarkHumanNotified (replaced) — also clears what failed raises left on the step.
--
-- No schema change, so there is no CodeGen output.
-- =====================================================================================================

-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Record that a Human step's request could not be raised.
--
-- @DelayMilliseconds is how long to wait before the next attempt, on the database clock; NULL means
-- there is none, and the step is Failed with the reason.
--
-- Guarded on the attempt count the caller read: two instances that both failed the same attempt count
-- it once. Pending and unclaimed means a step that has meanwhile been asked (ClaimedBy then holds the
-- notified marker), answered or cancelled is left alone.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spTaskGraphRecordRaiseFailure]
    @TaskID UNIQUEIDENTIFIER,
    @ExpectedAttemptCount INT,
    @DelayMilliseconds INT,
    @ErrorMessage NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [${flyway:defaultSchema}].[Task]
    SET [AttemptCount] = [AttemptCount] + 1,
        [ErrorMessage] = @ErrorMessage,
        [Status] = CASE WHEN @DelayMilliseconds IS NULL THEN 'Failed' ELSE [Status] END,
        [CompletedAt] = CASE WHEN @DelayMilliseconds IS NULL THEN SYSDATETIMEOFFSET() ELSE [CompletedAt] END,
        [NextAttemptAt] = DATEADD(MILLISECOND, @DelayMilliseconds, SYSDATETIMEOFFSET())
    WHERE [ID] = @TaskID
      AND [Status] = 'Pending'
      AND [ClaimedBy] IS NULL
      AND [AttemptCount] = @ExpectedAttemptCount;
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spTaskGraphRecordRaiseFailure] TO [cdp_Developer], [cdp_Integration];
GO

-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Mark a human task as notified, once. ClaimedBy doubles as the notification marker for human tasks,
-- and the IS NULL guard is what makes the notification exactly-once across instances.
--
-- The step has now been asked, so what earlier failed raises left on it is cleared in the same
-- statement: a waiting step must not show an error that is over, and if its request is cancelled and
-- it is asked again, that raise starts with all its attempts.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spTaskGraphMarkHumanNotified]
    @TaskID UNIQUEIDENTIFIER,
    @Marker NVARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [${flyway:defaultSchema}].[Task]
    SET [ClaimedBy] = @Marker,
        [AttemptCount] = 0,
        [NextAttemptAt] = NULL,
        [ErrorMessage] = NULL
    WHERE [ID] = @TaskID
      AND [Status] = 'Pending'
      AND [ClaimedBy] IS NULL;
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spTaskGraphMarkHumanNotified] TO [cdp_Developer], [cdp_Integration];
GO
