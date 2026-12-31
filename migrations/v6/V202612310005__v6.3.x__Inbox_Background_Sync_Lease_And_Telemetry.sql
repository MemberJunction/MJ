-- =============================================================================
-- Unified Inbox Scheduled Background Sync — Account Lease, Fencing & Telemetry
-- =============================================================================
-- 1. Adds atomic sync lease, background scheduling, config-revision fencing,
--    cooldown preservation, durable reauth-notification & reconnect-generation
--    columns to [${flyway:defaultSchema}].[InboxAccount]:
--      - SyncLeaseOwner               : Unique worker/invocation lease token
--      - SyncLeaseExpiresAt           : UTC expiry enabling automatic crash takeover
--      - LastBackgroundSyncAt         : Last scheduled background sync attempt timestamp
--      - NextBackgroundSyncAt         : Next eligible background sync timestamp (NULL = due now)
--      - ConsecutiveSyncErrors        : Consecutive failure count driving exponential backoff
--      - ReauthNotifiedAt             : Once-only owner reauth alert delivery timestamp
--      - ReauthNotificationPending    : Durable flag ensuring failed/crashed reauth alerts retry
--      - LastReauthEpisodeConnectedAt : ConnectedAt snapshot when entering Reauth Required
--      - SyncConfigRevision           : Monotonic revision fencing policy/cursor edits vs in-flight sync
--      - ProviderRetryAfterUntil      : Authoritative provider Retry-After deadline preserved across edits
--      - BackgroundSyncIntervalMinutes: Optional per-account override interval (1..1440 minutes)
--
--    All 11 columns have AllowUpdateAPI = 0 in EntityField metadata so generic CRUD
--    (spCreateInboxAccount, spUpdateInboxAccount, spDeleteAIAgent, GraphQL inputs)
--    never overwrites operational sync/lease state.
--
-- 2. Adds composite filtered indexes for overdue discovery & reauth reconciliation.
--
-- 3. Adds 7 guarded static stored procedures (bounded 5s lock timeout, explicit
--    UPDLOCK/ROWLOCK with post-lock SYSDATETIMEOFFSET(), ownership chaining to cdp_UI):
--      - spInboxAcquireAccountSyncLease
--      - spInboxRenewAccountSyncLease
--      - spInboxReleaseAccountSyncLease
--      - spInboxCommitAccountSyncBookkeeping
--      - spInboxMarkReauthNotificationDelivered
--      - spInboxResetAccountAfterReconnect
--      - spInboxUpdateAccountSyncConfig
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- =============================================================================
-- 1. Schema Columns, Constraints & Indexes on InboxAccount
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
ADD [SyncLeaseOwner] NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SyncLeaseExpiresAt] DATETIMEOFFSET NULL,
    [LastBackgroundSyncAt] DATETIMEOFFSET NULL,
    [NextBackgroundSyncAt] DATETIMEOFFSET NULL,
    [ConsecutiveSyncErrors] INT NOT NULL CONSTRAINT [DF_InboxAccount_ConsecutiveSyncErrors] DEFAULT 0,
    [ReauthNotifiedAt] DATETIMEOFFSET NULL,
    [ReauthNotificationPending] BIT NOT NULL CONSTRAINT [DF_InboxAccount_ReauthNotificationPending] DEFAULT 0,
    [LastReauthEpisodeConnectedAt] DATETIMEOFFSET NULL,
    [SyncConfigRevision] INT NOT NULL CONSTRAINT [DF_InboxAccount_SyncConfigRevision] DEFAULT 0,
    [ProviderRetryAfterUntil] DATETIMEOFFSET NULL,
    [BackgroundSyncIntervalMinutes] INT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
ADD CONSTRAINT [CK_InboxAccount_ConsecutiveSyncErrors]
    CHECK ([ConsecutiveSyncErrors] >= 0),
    CONSTRAINT [CK_InboxAccount_SyncConfigRevision]
    CHECK ([SyncConfigRevision] >= 0),
    CONSTRAINT [CK_InboxAccount_BackgroundSyncIntervalMinutes]
    CHECK ([BackgroundSyncIntervalMinutes] >= 1 AND [BackgroundSyncIntervalMinutes] <= 1440);
GO

CREATE NONCLUSTERED INDEX [IDX_InboxAccount_BackgroundSyncDue]
    ON [${flyway:defaultSchema}].[InboxAccount] ([IsActive], [NextBackgroundSyncAt], [HealthStatus])
    WHERE [IsActive] = 1;
GO

CREATE NONCLUSTERED INDEX [IDX_InboxAccount_ReauthReconcile]
    ON [${flyway:defaultSchema}].[InboxAccount] ([HealthStatus], [ReauthNotificationPending], [UserConnectedAccountID])
    WHERE [IsActive] = 1 AND [HealthStatus] = N'Reauth Required';
GO

-- =============================================================================
-- 2. Guarded Atomic Account Sync Lease & Bookkeeping Procedures (static T-SQL)
-- =============================================================================

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxAcquireAccountSyncLease]
    @AccountID UNIQUEIDENTIFIER,
    @LeaseOwner NVARCHAR(150),
    @LeaseDurationSeconds INT = 420,
    @RequireBackgroundDue BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @LeaseOwner IS NULL OR LEN(LTRIM(RTRIM(@LeaseOwner))) = 0
    BEGIN
        SELECT CAST(0 AS INT) AS [Acquired],
               CAST(NULL AS NVARCHAR(150)) AS [SyncLeaseOwner],
               CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
        RETURN;
    END

    DECLARE @SafeSeconds INT = CASE
        WHEN @LeaseDurationSeconds IS NULL OR @LeaseDurationSeconds < 30 THEN 30
        WHEN @LeaseDurationSeconds > 3600 THEN 3600
        ELSE @LeaseDurationSeconds
    END;
    DECLARE @Acquired TABLE (
        [ID] UNIQUEIDENTIFIER,
        [SyncLeaseOwner] NVARCHAR(150),
        [SyncLeaseExpiresAt] DATETIMEOFFSET
    );

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    -- Acquire exclusive row lock first, then sample wall-clock time AFTER lock wait completes (R2-M04).
    DECLARE @RowLocked BIT = 0;
    SELECT @RowLocked = 1
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    IF @RowLocked = 1
    BEGIN
        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @ExpiresAt DATETIMEOFFSET = DATEADD(SECOND, @SafeSeconds, @Now);

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncLeaseOwner] = @LeaseOwner,
            [SyncLeaseExpiresAt] = @ExpiresAt
        OUTPUT INSERTED.[ID], INSERTED.[SyncLeaseOwner], INSERTED.[SyncLeaseExpiresAt]
          INTO @Acquired ([ID], [SyncLeaseOwner], [SyncLeaseExpiresAt])
        WHERE [ID] = @AccountID
          AND [IsActive] = 1
          AND (
              [SyncLeaseOwner] IS NULL
              OR [SyncLeaseExpiresAt] IS NULL
              OR [SyncLeaseExpiresAt] <= @Now
              OR [SyncLeaseOwner] = @LeaseOwner
          )
          AND (
              ISNULL(@RequireBackgroundDue, 0) = 0
              OR (
                  [HealthStatus] <> N'Reauth Required'
                  AND ([NextBackgroundSyncAt] IS NULL OR [NextBackgroundSyncAt] <= @Now)
                  AND ([ProviderRetryAfterUntil] IS NULL OR [ProviderRetryAfterUntil] <= @Now)
              )
          );
    END

    IF @StartedTran = 1 COMMIT TRANSACTION;

    IF EXISTS (SELECT 1 FROM @Acquired)
        SELECT CAST(1 AS INT) AS [Acquired],
               [SyncLeaseOwner],
               [SyncLeaseExpiresAt]
        FROM @Acquired;
    ELSE
        SELECT CAST(0 AS INT) AS [Acquired],
               CAST(NULL AS NVARCHAR(150)) AS [SyncLeaseOwner],
               CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAcquireAccountSyncLease] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAcquireAccountSyncLease] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxAcquireAccountSyncLease] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxRenewAccountSyncLease]
    @AccountID UNIQUEIDENTIFIER,
    @LeaseOwner NVARCHAR(150),
    @LeaseDurationSeconds INT = 420
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @LeaseOwner IS NULL OR LEN(LTRIM(RTRIM(@LeaseOwner))) = 0
    BEGIN
        SELECT CAST(0 AS INT) AS [Renewed],
               CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
        RETURN;
    END

    DECLARE @SafeSeconds INT = CASE
        WHEN @LeaseDurationSeconds IS NULL OR @LeaseDurationSeconds < 30 THEN 30
        WHEN @LeaseDurationSeconds > 3600 THEN 3600
        ELSE @LeaseDurationSeconds
    END;
    DECLARE @Renewed TABLE (
        [SyncLeaseExpiresAt] DATETIMEOFFSET
    );

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    DECLARE @RowLocked BIT = 0;
    SELECT @RowLocked = 1
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    IF @RowLocked = 1
    BEGIN
        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @ExpiresAt DATETIMEOFFSET = DATEADD(SECOND, @SafeSeconds, @Now);

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncLeaseExpiresAt] = @ExpiresAt
        OUTPUT INSERTED.[SyncLeaseExpiresAt]
          INTO @Renewed ([SyncLeaseExpiresAt])
        WHERE [ID] = @AccountID
          AND [SyncLeaseOwner] = @LeaseOwner
          AND [SyncLeaseExpiresAt] > @Now;
    END

    IF @StartedTran = 1 COMMIT TRANSACTION;

    IF EXISTS (SELECT 1 FROM @Renewed)
        SELECT CAST(1 AS INT) AS [Renewed], [SyncLeaseExpiresAt] FROM @Renewed;
    ELSE
        SELECT CAST(0 AS INT) AS [Renewed], CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxRenewAccountSyncLease] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxRenewAccountSyncLease] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxRenewAccountSyncLease] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease]
    @AccountID UNIQUEIDENTIFIER,
    @LeaseOwner NVARCHAR(150)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @LeaseOwner IS NULL OR LEN(LTRIM(RTRIM(@LeaseOwner))) = 0
    BEGIN
        SELECT CAST(0 AS INT) AS [Released];
        RETURN;
    END

    UPDATE [${flyway:defaultSchema}].[InboxAccount]
    SET [SyncLeaseOwner] = NULL,
        [SyncLeaseExpiresAt] = NULL
    WHERE [ID] = @AccountID
      AND [SyncLeaseOwner] = @LeaseOwner;

    SELECT CASE WHEN @@ROWCOUNT > 0 THEN CAST(1 AS INT) ELSE CAST(0 AS INT) END AS [Released];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping]
    @AccountID UNIQUEIDENTIFIER,
    @LeaseOwner NVARCHAR(150),
    @ExpectedConfigRevision INT,
    @ExpectedConnectedAccountID UNIQUEIDENTIFIER = NULL,
    @ExpectedConnectedAt DATETIMEOFFSET = NULL,
    @HealthStatus NVARCHAR(30),
    @UpdateLastSyncError BIT = 0,
    @LastSyncError NVARCHAR(MAX) = NULL,
    @UpdateCursor BIT = 0,
    @SyncCursorJSON NVARCHAR(MAX) = NULL,
    @LastSyncedAt DATETIMEOFFSET = NULL,
    @LastBackgroundSyncAt DATETIMEOFFSET = NULL,
    @UpdateNextBackgroundSyncAt BIT = 0,
    @NextBackgroundSyncAt DATETIMEOFFSET = NULL,
    @ConsecutiveSyncErrors INT = 0,
    @ProviderRetryAfterUntil DATETIMEOFFSET = NULL,
    @ClearProviderRetryAfter BIT = 0,
    @EnterReauthEpisode BIT = 0,
    @FallbackIntervalMinutes INT = 5,
    @MinIntervalMinutes INT = 5
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @LeaseOwner IS NULL OR LEN(LTRIM(RTRIM(@LeaseOwner))) = 0
    BEGIN
        SELECT CAST(0 AS INT) AS [Committed],
               N'INVALID_ARGS' AS [Reason],
               CAST(0 AS INT) AS [ShouldSendReauthNotification],
               CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    DECLARE @LiveLeaseOwner NVARCHAR(150);
    DECLARE @LiveLeaseExpiresAt DATETIMEOFFSET;
    DECLARE @LiveConfigRevision INT;
    DECLARE @LiveUserConnectedAccountID UNIQUEIDENTIFIER;
    DECLARE @LiveBgInterval INT;
    DECLARE @LiveCursorJSON NVARCHAR(MAX);
    DECLARE @LiveReauthNotifiedAt DATETIMEOFFSET;
    DECLARE @LiveProviderRetryAfterUntil DATETIMEOFFSET;
    DECLARE @Found BIT = 0;

    SELECT @Found = 1,
           @LiveLeaseOwner = [SyncLeaseOwner],
           @LiveLeaseExpiresAt = [SyncLeaseExpiresAt],
           @LiveConfigRevision = [SyncConfigRevision],
           @LiveUserConnectedAccountID = [UserConnectedAccountID],
           @LiveBgInterval = [BackgroundSyncIntervalMinutes],
           @LiveCursorJSON = [SyncCursorJSON],
           @LiveReauthNotifiedAt = [ReauthNotifiedAt],
           @LiveProviderRetryAfterUntil = [ProviderRetryAfterUntil]
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();

    IF @Found = 0
    BEGIN
        IF @StartedTran = 1 COMMIT TRANSACTION;
        SELECT CAST(0 AS INT) AS [Committed],
               N'NOT_FOUND' AS [Reason],
               CAST(0 AS INT) AS [ShouldSendReauthNotification],
               CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt];
        RETURN;
    END

    -- R2-H03: Atomic lease fencing inside the same locked transaction
    IF @LiveLeaseOwner IS NULL OR @LiveLeaseOwner <> @LeaseOwner OR @LiveLeaseExpiresAt IS NULL OR @LiveLeaseExpiresAt <= @Now
    BEGIN
        IF @StartedTran = 1 COMMIT TRANSACTION;
        SELECT CAST(0 AS INT) AS [Committed],
               N'LEASE_LOST' AS [Reason],
               CAST(0 AS INT) AS [ShouldSendReauthNotification],
               CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt];
        RETURN;
    END

    -- R2-H06: Atomic reconnect-generation fencing before entering Reauth Required
    DECLARE @LiveUcaStatus NVARCHAR(50) = NULL;
    DECLARE @LiveUcaConnectedAt DATETIMEOFFSET = NULL;
    DECLARE @EffectiveUcaID UNIQUEIDENTIFIER = COALESCE(@ExpectedConnectedAccountID, @LiveUserConnectedAccountID);
    IF @EnterReauthEpisode = 1 AND @EffectiveUcaID IS NOT NULL
    BEGIN
        SELECT @LiveUcaStatus = [Status],
               @LiveUcaConnectedAt = [ConnectedAt]
        FROM [${flyway:defaultSchema}].[UserConnectedAccount]
        WHERE [ID] = @EffectiveUcaID;

        IF @LiveUcaStatus = N'Connected'
           AND @LiveUcaConnectedAt IS NOT NULL
           AND (@ExpectedConnectedAt IS NULL OR @LiveUcaConnectedAt >= DATEADD(MILLISECOND, 1, @ExpectedConnectedAt))
        BEGIN
            IF @StartedTran = 1 COMMIT TRANSACTION;
            SELECT CAST(0 AS INT) AS [Committed],
                   N'RECONNECTED' AS [Reason],
                   CAST(0 AS INT) AS [ShouldSendReauthNotification],
                   CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt];
            RETURN;
        END
    END

    -- R2-M16: Preserve the longest active provider Retry-After cooldown
    DECLARE @EffectiveCooldown DATETIMEOFFSET = CASE
        WHEN @ClearProviderRetryAfter = 1 THEN NULL
        WHEN @ProviderRetryAfterUntil IS NOT NULL AND (@LiveProviderRetryAfterUntil IS NULL OR @ProviderRetryAfterUntil > @LiveProviderRetryAfterUntil) THEN @ProviderRetryAfterUntil
        WHEN @LiveProviderRetryAfterUntil IS NOT NULL AND @LiveProviderRetryAfterUntil > @Now THEN @LiveProviderRetryAfterUntil
        ELSE NULL
    END;

    -- R2-H12: Recompute NextBackgroundSyncAt from live config if SyncConfigRevision advanced mid-sync
    DECLARE @ConfigChanged BIT = CASE WHEN @LiveConfigRevision <> @ExpectedConfigRevision THEN 1 ELSE 0 END;
    DECLARE @EffectiveNextSync DATETIMEOFFSET = NULL;
    DECLARE @ApplyNextSync BIT = @UpdateNextBackgroundSyncAt;

    IF @EnterReauthEpisode = 1
    BEGIN
        SET @EffectiveNextSync = NULL;
        SET @ApplyNextSync = 1;
    END
    ELSE IF @ConfigChanged = 1 AND @HealthStatus = N'Healthy'
    BEGIN
        SET @ApplyNextSync = 1;
        IF @LiveCursorJSON IS NULL
            SET @EffectiveNextSync = @EffectiveCooldown; -- cursor reset: due immediately once cooldown expires
        ELSE
        BEGIN
            DECLARE @SafeMin INT = CASE WHEN @MinIntervalMinutes IS NULL OR @MinIntervalMinutes < 1 THEN 1 ELSE @MinIntervalMinutes END;
            DECLARE @SafeDef INT = CASE WHEN @FallbackIntervalMinutes IS NULL OR @FallbackIntervalMinutes < @SafeMin THEN @SafeMin ELSE @FallbackIntervalMinutes END;
            DECLARE @EffMin INT = CASE
                WHEN @LiveBgInterval IS NOT NULL AND @LiveBgInterval >= @SafeMin THEN @LiveBgInterval
                WHEN @LiveBgInterval IS NOT NULL THEN @SafeMin
                ELSE @SafeDef
            END;
            SET @EffectiveNextSync = DATEADD(MINUTE, @EffMin, COALESCE(@LastSyncedAt, @Now));
            IF @EffectiveCooldown IS NOT NULL AND @EffectiveCooldown > @EffectiveNextSync
                SET @EffectiveNextSync = @EffectiveCooldown;
        END
    END
    ELSE IF @UpdateNextBackgroundSyncAt = 1
    BEGIN
        SET @EffectiveNextSync = @NextBackgroundSyncAt;
        IF @EffectiveCooldown IS NOT NULL AND (@EffectiveNextSync IS NULL OR @EffectiveCooldown > @EffectiveNextSync)
            SET @EffectiveNextSync = @EffectiveCooldown;
    END

    DECLARE @ShouldNotify BIT = CASE
        WHEN @EnterReauthEpisode = 1 AND @LiveReauthNotifiedAt IS NULL THEN 1
        ELSE 0
    END;

    UPDATE [${flyway:defaultSchema}].[InboxAccount]
    SET [HealthStatus] = @HealthStatus,
        [LastSyncError] = CASE WHEN @UpdateLastSyncError = 1 THEN @LastSyncError ELSE [LastSyncError] END,
        [SyncCursorJSON] = CASE WHEN @UpdateCursor = 1 AND @ConfigChanged = 0 THEN @SyncCursorJSON ELSE [SyncCursorJSON] END,
        [LastSyncedAt] = COALESCE(@LastSyncedAt, [LastSyncedAt]),
        [LastBackgroundSyncAt] = COALESCE(@LastBackgroundSyncAt, [LastBackgroundSyncAt]),
        [NextBackgroundSyncAt] = CASE WHEN @ApplyNextSync = 1 THEN @EffectiveNextSync ELSE [NextBackgroundSyncAt] END,
        [ConsecutiveSyncErrors] = CASE WHEN @ConsecutiveSyncErrors < 0 THEN 0 ELSE @ConsecutiveSyncErrors END,
        [ProviderRetryAfterUntil] = @EffectiveCooldown,
        [ReauthNotifiedAt] = CASE WHEN @HealthStatus = N'Healthy' THEN NULL ELSE [ReauthNotifiedAt] END,
        [ReauthNotificationPending] = CASE
            WHEN @HealthStatus = N'Healthy' THEN 0
            WHEN @EnterReauthEpisode = 1 AND [ReauthNotifiedAt] IS NULL THEN 1
            ELSE [ReauthNotificationPending]
        END,
        [LastReauthEpisodeConnectedAt] = CASE
            WHEN @HealthStatus = N'Healthy' THEN NULL
            WHEN @EnterReauthEpisode = 1 THEN COALESCE(@LiveUcaConnectedAt, @ExpectedConnectedAt, [LastReauthEpisodeConnectedAt])
            ELSE [LastReauthEpisodeConnectedAt]
        END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE [ID] = @AccountID
      AND [SyncLeaseOwner] = @LeaseOwner
      AND [SyncLeaseExpiresAt] > @Now;

    DECLARE @Rows INT = @@ROWCOUNT;
    IF @StartedTran = 1 COMMIT TRANSACTION;

    IF @Rows > 0
        SELECT CAST(1 AS INT) AS [Committed],
               N'OK' AS [Reason],
               CAST(@ShouldNotify AS INT) AS [ShouldSendReauthNotification],
               @EffectiveNextSync AS [ResultingNextBackgroundSyncAt];
    ELSE
        SELECT CAST(0 AS INT) AS [Committed],
               N'LEASE_LOST' AS [Reason],
               CAST(0 AS INT) AS [ShouldSendReauthNotification],
               CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered]
    @AccountID UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Marked];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    DECLARE @RowLocked BIT = 0;
    SELECT @RowLocked = 1
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    DECLARE @Marked INT = 0;
    IF @RowLocked = 1
    BEGIN
        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [ReauthNotifiedAt] = @Now,
            [ReauthNotificationPending] = 0,
            [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] = @AccountID
          AND [HealthStatus] = N'Reauth Required'
          AND [ReauthNotifiedAt] IS NULL;
        SET @Marked = CASE WHEN @@ROWCOUNT > 0 THEN 1 ELSE 0 END;
    END
    IF @StartedTran = 1 COMMIT TRANSACTION;

    SELECT @Marked AS [Marked];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect]
    @AccountID UNIQUEIDENTIFIER,
    @ConnectedAccountID UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @ConnectedAccountID IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Reset];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    DECLARE @RowLocked BIT = 0;
    SELECT @RowLocked = 1
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    DECLARE @WasReset INT = 0;
    IF @RowLocked = 1 AND EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[UserConnectedAccount]
        WHERE [ID] = @ConnectedAccountID
          AND [Status] = N'Connected'
    )
    BEGIN
        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [HealthStatus] = N'Healthy',
            [LastSyncError] = NULL,
            [ConsecutiveSyncErrors] = 0,
            [ReauthNotifiedAt] = NULL,
            [ReauthNotificationPending] = 0,
            [LastReauthEpisodeConnectedAt] = NULL,
            [NextBackgroundSyncAt] = CASE
                WHEN [ProviderRetryAfterUntil] IS NOT NULL AND [ProviderRetryAfterUntil] > @Now THEN [ProviderRetryAfterUntil]
                ELSE NULL
            END,
            [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] = @AccountID
          AND [UserConnectedAccountID] = @ConnectedAccountID
          AND ([HealthStatus] = N'Reauth Required' OR [ReauthNotifiedAt] IS NOT NULL OR [ReauthNotificationPending] = 1);
        SET @WasReset = CASE WHEN @@ROWCOUNT > 0 THEN 1 ELSE 0 END;
    END
    IF @StartedTran = 1 COMMIT TRANSACTION;

    SELECT @WasReset AS [Reset];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig]
    @AccountID UNIQUEIDENTIFIER,
    @UpdateSyncPolicy BIT = 0,
    @SyncPolicyJSON NVARCHAR(MAX) = NULL,
    @ResetCursor BIT = 0,
    @UpdateBgInterval BIT = 0,
    @BackgroundSyncIntervalMinutes INT = NULL,
    @UpdateIsActive BIT = 0,
    @IsActive BIT = NULL,
    @UpdateNextBackgroundSyncAt BIT = 0,
    @NextBackgroundSyncAt DATETIMEOFFSET = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Updated],
               CAST(0 AS INT) AS [SyncConfigRevision],
               CAST(NULL AS DATETIMEOFFSET) AS [NextBackgroundSyncAt];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    DECLARE @Found BIT = 0;
    DECLARE @LiveHealth NVARCHAR(30);
    DECLARE @LiveCooldown DATETIMEOFFSET;

    SELECT @Found = 1,
           @LiveHealth = [HealthStatus],
           @LiveCooldown = [ProviderRetryAfterUntil]
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    DECLARE @Updated TABLE (
        [SyncConfigRevision] INT,
        [NextBackgroundSyncAt] DATETIMEOFFSET
    );

    IF @Found = 1
    BEGIN
        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @ActiveCooldown DATETIMEOFFSET = CASE
            WHEN @LiveCooldown IS NOT NULL AND @LiveCooldown > @Now THEN @LiveCooldown
            ELSE NULL
        END;
        DECLARE @EffectiveNextSync DATETIMEOFFSET = NULL;
        DECLARE @ShouldWriteNext BIT = CASE
            WHEN @LiveHealth = N'Reauth Required' THEN 0
            WHEN @ResetCursor = 1 OR @UpdateNextBackgroundSyncAt = 1 THEN 1
            ELSE 0
        END;

        IF @ShouldWriteNext = 1
        BEGIN
            IF @ResetCursor = 1
                SET @EffectiveNextSync = @ActiveCooldown; -- R2-M16: preserve active cooldown even on cursor reset
            ELSE
                SET @EffectiveNextSync = CASE
                    WHEN @ActiveCooldown IS NOT NULL AND (@NextBackgroundSyncAt IS NULL OR @ActiveCooldown > @NextBackgroundSyncAt) THEN @ActiveCooldown
                    ELSE @NextBackgroundSyncAt
                END;
        END

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncPolicyJSON] = CASE WHEN @UpdateSyncPolicy = 1 THEN @SyncPolicyJSON ELSE [SyncPolicyJSON] END,
            [SyncCursorJSON] = CASE WHEN @ResetCursor = 1 THEN NULL ELSE [SyncCursorJSON] END,
            [BackgroundSyncIntervalMinutes] = CASE WHEN @UpdateBgInterval = 1 THEN @BackgroundSyncIntervalMinutes ELSE [BackgroundSyncIntervalMinutes] END,
            [IsActive] = CASE WHEN @UpdateIsActive = 1 THEN @IsActive ELSE [IsActive] END,
            [NextBackgroundSyncAt] = CASE WHEN @ShouldWriteNext = 1 THEN @EffectiveNextSync ELSE [NextBackgroundSyncAt] END,
            [SyncConfigRevision] = [SyncConfigRevision] + 1,
            [__mj_UpdatedAt] = GETUTCDATE()
        OUTPUT INSERTED.[SyncConfigRevision], INSERTED.[NextBackgroundSyncAt]
          INTO @Updated ([SyncConfigRevision], [NextBackgroundSyncAt])
        WHERE [ID] = @AccountID;
    END
    IF @StartedTran = 1 COMMIT TRANSACTION;

    IF EXISTS (SELECT 1 FROM @Updated)
        SELECT CAST(1 AS INT) AS [Updated],
               [SyncConfigRevision],
               [NextBackgroundSyncAt]
        FROM @Updated;
    ELSE
        SELECT CAST(0 AS INT) AS [Updated],
               CAST(0 AS INT) AS [SyncConfigRevision],
               CAST(NULL AS DATETIMEOFFSET) AS [NextBackgroundSyncAt];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] TO [cdp_UI];
GO

-- =============================================================================
-- 3. Extended Properties (Column Descriptions)
-- =============================================================================

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Unique worker/invocation lease token currently holding the atomic sync lease for this account (NULL when idle).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'SyncLeaseOwner';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC expiration timestamp of the active sync lease; expired leases are automatically eligible for crash-recovery takeover.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'SyncLeaseExpiresAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp of the most recent scheduled background sync attempt for this account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'LastBackgroundSyncAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Next eligible UTC timestamp for scheduled background sync (NULL = immediately eligible unless HealthStatus is Reauth Required).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'NextBackgroundSyncAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Consecutive transient sync failure count driving exponential backoff; reset to 0 on healthy sync or re-authentication.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ConsecutiveSyncErrors';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp when the owner was notified once that this account requires re-authentication; cleared automatically on re-auth or healthy sync.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ReauthNotifiedAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Durable flag set atomically when entering a Reauth Required episode so notification delivery retries independently until delivered or re-authenticated.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ReauthNotificationPending';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Snapshot of the linked UserConnectedAccount.ConnectedAt captured when entering Reauth Required so background reconciliation detects missed reconnect resets.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'LastReauthEpisodeConnectedAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Monotonic revision incremented on every sync policy, cursor reset, or interval change to fence stale in-flight sync commits.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'SyncConfigRevision';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Authoritative provider Retry-After cooldown deadline preserved independently of sync policy or interval edits.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ProviderRetryAfterUntil';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional per-account background sync interval override in minutes (1..1440; honored when Inbox.BackgroundSyncAllowUserOverride is true and clamped to Inbox.BackgroundSyncMinIntervalMinutes).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'BackgroundSyncIntervalMinutes';
GO






















































-- =============================================================================
-- CodeGen Output (EntityField metadata, EntityIndex metadata, vwInboxAccounts)
-- =============================================================================

/* SQL text to insert 11 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'af42c051-579a-427b-a25b-3130f468cdd7' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'SyncLeaseOwner')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'af42c051-579a-427b-a25b-3130f468cdd7',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'SyncLeaseOwner',
            'Sync Lease Owner',
            'Unique worker/invocation lease token currently holding the atomic sync lease for this account (NULL when idle).',
            'nvarchar',
            300,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c661c1f-2c46-4d9e-912a-e9382065c44b' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'SyncLeaseExpiresAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8c661c1f-2c46-4d9e-912a-e9382065c44b',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'SyncLeaseExpiresAt',
            'Sync Lease Expires At',
            'UTC expiration timestamp of the active sync lease; expired leases are automatically eligible for crash-recovery takeover.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e6ba9e9e-a6a7-4205-8b28-253b42c41a42' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'LastBackgroundSyncAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e6ba9e9e-a6a7-4205-8b28-253b42c41a42',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'LastBackgroundSyncAt',
            'Last Background Sync At',
            'UTC timestamp of the most recent scheduled background sync attempt for this account.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '30adc80c-577a-4b9a-9200-e8838623edcd' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'NextBackgroundSyncAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '30adc80c-577a-4b9a-9200-e8838623edcd',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'NextBackgroundSyncAt',
            'Next Background Sync At',
            'Next eligible UTC timestamp for scheduled background sync (NULL = immediately eligible unless HealthStatus is Reauth Required).',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'baffb7c1-800d-4ab5-a4a0-5d3f4dfc34bd' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ConsecutiveSyncErrors')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'baffb7c1-800d-4ab5-a4a0-5d3f4dfc34bd',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ConsecutiveSyncErrors',
            'Consecutive Sync Errors',
            'Consecutive transient sync failure count driving exponential backoff; reset to 0 on healthy sync or re-authentication.',
            'int',
            4,
            10,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6bac67c4-f140-4460-9f4e-ab8b5a3f625f' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ReauthNotifiedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6bac67c4-f140-4460-9f4e-ab8b5a3f625f',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ReauthNotifiedAt',
            'Reauth Notified At',
            'UTC timestamp when the owner was notified once that this account requires re-authentication; cleared automatically on re-auth or healthy sync.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '01c257ab-68eb-4346-a81b-c68240782c07' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ReauthNotificationPending')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '01c257ab-68eb-4346-a81b-c68240782c07',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ReauthNotificationPending',
            'Reauth Notification Pending',
            'Durable flag set atomically when entering a Reauth Required episode so notification delivery retries independently until delivered or re-authenticated.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b2a3d2c-8b5c-4dc7-ba96-37afea7c78e5' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'LastReauthEpisodeConnectedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '1b2a3d2c-8b5c-4dc7-ba96-37afea7c78e5',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'LastReauthEpisodeConnectedAt',
            'Last Reauth Episode Connected At',
            'Snapshot of the linked UserConnectedAccount.ConnectedAt captured when entering Reauth Required so background reconciliation detects missed reconnect resets.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df218fc0-1f2e-430f-86b8-3298bf0bc97b' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'SyncConfigRevision')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'df218fc0-1f2e-430f-86b8-3298bf0bc97b',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'SyncConfigRevision',
            'Sync Config Revision',
            'Monotonic revision incremented on every sync policy, cursor reset, or interval change to fence stale in-flight sync commits.',
            'int',
            4,
            10,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4f2c5ccf-8028-4aaf-a078-e753e97f870e' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ProviderRetryAfterUntil')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4f2c5ccf-8028-4aaf-a078-e753e97f870e',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'ProviderRetryAfterUntil',
            'Provider Retry After Until',
            'Authoritative provider Retry-After cooldown deadline preserved independently of sync policy or interval edits.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ef6e5467-f602-4e47-90c7-5a1101116821' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'BackgroundSyncIntervalMinutes')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ef6e5467-f602-4e47-90c7-5a1101116821',
            '732C52C9-E214-4011-9292-83C0BFBEB87D', -- Entity: MJ: Inbox Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),
            'BackgroundSyncIntervalMinutes',
            'Background Sync Interval Minutes',
            'Optional per-account background sync interval override in minutes (1..1440; honored when Inbox.BackgroundSyncAllowUserOverride is true and clamped to Inbox.BackgroundSyncMinIntervalMinutes).',
            'int',
            4,
            10,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

/* SQL text to sync entity indexes (1 added, 1 updated, 0 removed) */
DELETE FROM [${flyway:defaultSchema}].[EntityIndexField] WHERE [EntityIndexID] IN (SELECT ei.[ID] FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_BackgroundSyncDue' AND ei.[Status] = 'Active');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0dc66db9-c83e-4503-98cd-e2b754e7c2f4', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_InboxAccount_BackgroundSyncDue', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([IsActive]=(1))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_InboxAccount_BackgroundSyncDue');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1aee826-24b2-4de7-81b8-23fe28707d4e', ei.[ID], 'BE6E032B-C83D-4548-8D32-09059F06EED0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_BackgroundSyncDue' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d90d5df-4144-4c9c-bc52-6ee7c28608a2', ei.[ID], '30ADC80C-577A-4B9A-9200-E8838623EDCD', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_BackgroundSyncDue' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f3b5ebff-6113-4a98-b76c-9304461eb482', ei.[ID], 'D11BB272-6E86-4E05-9292-9D90343EEACC', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_BackgroundSyncDue' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c5326cff-4cb8-4570-87f6-1ba656c9c4a5', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'IDX_InboxAccount_ReauthReconcile', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([IsActive]=(1) AND [HealthStatus]=N''Reauth Required'')', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND existing.[Name] = 'IDX_InboxAccount_ReauthReconcile');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '790f9080-9556-4c69-b5bd-ef2f7e46b2f6', ei.[ID], 'D11BB272-6E86-4E05-9292-9D90343EEACC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_ReauthReconcile' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'aac4a6f1-e7fc-44f1-b938-f05e23d24571', ei.[ID], '01C257AB-68EB-4346-A81B-C68240782C07', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_ReauthReconcile' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f0627093-4c71-473a-b15b-e1e658c18d2a', ei.[ID], '6FF1B96C-CD74-4CDE-8CA3-911EEA60F1F2', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND ei.[Name] = 'IDX_InboxAccount_ReauthReconcile' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

/* Update attributes on "MJ: Conversations" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [SubtypeSelector] = '{"Path": "TypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "RequireResolvedSubtype": true, "Driver": {"Path": "TypeID.DriverClass", "BaseClass": "ConversationTypeDriver"}}'
                              WHERE [ID] = '13248F34-2837-EF11-86D4-6045BDEE16E6';

/* Update attributes on "MJ: Comments" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [SubtypeSelector] = '{"Path": "CommentTypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "RequireResolvedSubtype": true, "Driver": {"Path": "CommentTypeID.DriverClass", "BaseClass": "CommentTypeDriver"}, "UIDriver": {"Path": "CommentTypeID.UIDriverClass"}}'
                              WHERE [ID] = 'B46E1990-487D-45D6-B91E-A77D58ED0229';

GO
-- Enforce AllowUpdateAPI = 0 on all 11 server-managed background-sync & lease columns
-- so generic CRUD (spCreateInboxAccount, spUpdateInboxAccount, spDeleteAIAgent, GraphQL inputs)
-- never exposes or overwrites operational lease/sync state (R2-H02, R2-H11).
UPDATE [${flyway:defaultSchema}].[EntityField]
SET [AllowUpdateAPI] = 0
WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND [Name] IN (
      N'SyncLeaseOwner',
      N'SyncLeaseExpiresAt',
      N'LastBackgroundSyncAt',
      N'NextBackgroundSyncAt',
      N'ConsecutiveSyncErrors',
      N'ReauthNotifiedAt',
      N'ReauthNotificationPending',
      N'LastReauthEpisodeConnectedAt',
      N'SyncConfigRevision',
      N'ProviderRetryAfterUntil',
      N'BackgroundSyncIntervalMinutes'
  );

UPDATE [${flyway:defaultSchema}].[EntityField]
SET [IncludeInGeneratedForm] = 0
WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND [Name] IN (
      N'SyncLeaseOwner',
      N'SyncLeaseExpiresAt',
      N'ReauthNotificationPending',
      N'LastReauthEpisodeConnectedAt',
      N'SyncConfigRevision',
      N'ProviderRetryAfterUntil'
  );
GO

/* Base View SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: vwInboxAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  InboxAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwInboxAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwInboxAccounts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwInboxAccounts]
AS
SELECT
    i.*,
    MJInboxChannelType_ChannelTypeID.[Name] AS [ChannelType],
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJCredential_CredentialID.[Name] AS [Credential],
    MJAIAgent_AgentID.[Name] AS [Agent]
FROM
    [${flyway:defaultSchema}].[InboxAccount] AS i
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[InboxChannelType] AS MJInboxChannelType_ChannelTypeID
  ON
    [i].[ChannelTypeID] = MJInboxChannelType_ChannelTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [i].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_CredentialID
  ON
    [i].[CredentialID] = MJCredential_CredentialID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [i].[AgentID] = MJAIAgent_AgentID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI];

/* Base View Permissions SQL for MJ: Inbox Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Inbox Accounts
-- Item: Permissions for vwInboxAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI];
