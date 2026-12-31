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
    [ReauthEpisodeID] UNIQUEIDENTIFIER NULL,
    [ReauthNotificationClaimExpiresAt] DATETIMEOFFSET NULL,
    [SyncConfigRevision] INT NOT NULL CONSTRAINT [DF_InboxAccount_SyncConfigRevision] DEFAULT 0,
    [CursorResetRevision] INT NOT NULL CONSTRAINT [DF_InboxAccount_CursorResetRevision] DEFAULT 0,
    [ProviderRetryAfterUntil] DATETIMEOFFSET NULL,
    [BackgroundSyncIntervalMinutes] INT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[InboxAccount]
ADD CONSTRAINT [CK_InboxAccount_ConsecutiveSyncErrors]
    CHECK ([ConsecutiveSyncErrors] >= 0),
    CONSTRAINT [CK_InboxAccount_SyncConfigRevision]
    CHECK ([SyncConfigRevision] >= 0),
    CONSTRAINT [CK_InboxAccount_CursorResetRevision]
    CHECK ([CursorResetRevision] >= 0),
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

    DECLARE @EffLeaseDuration INT = ISNULL(@LeaseDurationSeconds, 420);
    DECLARE @SafeDuration INT = CASE
        WHEN @EffLeaseDuration < 30 THEN 30
        WHEN @EffLeaseDuration > 3600 THEN 3600
        ELSE @EffLeaseDuration
    END;

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @LockDummy UNIQUEIDENTIFIER;
        SELECT @LockDummy = [ID]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @NewExpiresAt DATETIMEOFFSET = DATEADD(SECOND, @SafeDuration, @Now);
        DECLARE @Claimed TABLE (
            [SyncLeaseOwner] NVARCHAR(150),
            [SyncLeaseExpiresAt] DATETIMEOFFSET
        );

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncLeaseOwner] = @LeaseOwner,
            [SyncLeaseExpiresAt] = @NewExpiresAt,
            [__mj_UpdatedAt] = GETUTCDATE()
        OUTPUT INSERTED.[SyncLeaseOwner], INSERTED.[SyncLeaseExpiresAt]
          INTO @Claimed ([SyncLeaseOwner], [SyncLeaseExpiresAt])
        WHERE [ID] = @AccountID
          AND [IsActive] = 1
          AND ([SyncLeaseOwner] IS NULL OR [SyncLeaseExpiresAt] IS NULL OR [SyncLeaseExpiresAt] <= @Now)
          AND (
              @RequireBackgroundDue = 0
              OR (
                  [HealthStatus] <> N'Reauth Required'
                  AND ([NextBackgroundSyncAt] IS NULL OR [NextBackgroundSyncAt] <= @Now)
                  AND ([ProviderRetryAfterUntil] IS NULL OR [ProviderRetryAfterUntil] <= @Now)
              )
          );

        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        IF EXISTS (SELECT 1 FROM @Claimed)
        BEGIN
            SELECT CAST(1 AS INT) AS [Acquired],
                   [SyncLeaseOwner],
                   [SyncLeaseExpiresAt]
            FROM @Claimed;
        END
        ELSE
        BEGIN
            SELECT CAST(0 AS INT) AS [Acquired],
                   [SyncLeaseOwner],
                   [SyncLeaseExpiresAt]
            FROM [${flyway:defaultSchema}].[InboxAccount]
            WHERE [ID] = @AccountID;
        END
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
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
        SELECT CAST(0 AS INT) AS [Renewed], CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
        RETURN;
    END

    DECLARE @EffLeaseDuration INT = ISNULL(@LeaseDurationSeconds, 420);
    DECLARE @SafeDuration INT = CASE
        WHEN @EffLeaseDuration < 30 THEN 30
        WHEN @EffLeaseDuration > 3600 THEN 3600
        ELSE @EffLeaseDuration
    END;

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @LockDummy UNIQUEIDENTIFIER;
        SELECT @LockDummy = [ID]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @NewExpiresAt DATETIMEOFFSET = DATEADD(SECOND, @SafeDuration, @Now);
        DECLARE @Renewed TABLE ([SyncLeaseExpiresAt] DATETIMEOFFSET);

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncLeaseExpiresAt] = @NewExpiresAt,
            [__mj_UpdatedAt] = GETUTCDATE()
        OUTPUT INSERTED.[SyncLeaseExpiresAt] INTO @Renewed ([SyncLeaseExpiresAt])
        WHERE [ID] = @AccountID
          AND [SyncLeaseOwner] = @LeaseOwner
          AND [SyncLeaseExpiresAt] > @Now;

        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        IF EXISTS (SELECT 1 FROM @Renewed)
            SELECT CAST(1 AS INT) AS [Renewed], [SyncLeaseExpiresAt] FROM @Renewed;
        ELSE
            SELECT CAST(0 AS INT) AS [Renewed], CAST(NULL AS DATETIMEOFFSET) AS [SyncLeaseExpiresAt];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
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

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;
        UPDATE [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        SET [SyncLeaseOwner] = NULL,
            [SyncLeaseExpiresAt] = NULL,
            [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] = @AccountID
          AND [SyncLeaseOwner] = @LeaseOwner;

        DECLARE @Rows INT = @@ROWCOUNT;
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        SELECT CASE WHEN @Rows > 0 THEN CAST(1 AS INT) ELSE CAST(0 AS INT) END AS [Released];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxReleaseAccountSyncLease] TO [cdp_UI];
GO

-- R3-H02 / R4-H01: Transactional lease fencing assertion executed inside the caller's active transaction
-- so stale workers cannot persist messages, threads, read-state, or ingestion metadata after lease takeover.
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxAssertAccountSyncLeaseHeld]
    @AccountID UNIQUEIDENTIFIER,
    @LeaseOwner NVARCHAR(150)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @LeaseOwner IS NULL OR LEN(LTRIM(RTRIM(@LeaseOwner))) = 0
    BEGIN
        SELECT CAST(0 AS INT) AS [Held];
        RETURN;
    END

    DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
    DECLARE @Held INT = 0;

    SELECT @Held = CASE
        WHEN [IsActive] = 1 AND [SyncLeaseOwner] = @LeaseOwner AND [SyncLeaseExpiresAt] > @Now THEN 1
        ELSE 0
    END
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    SELECT ISNULL(@Held, 0) AS [Held];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertAccountSyncLeaseHeld] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertAccountSyncLeaseHeld] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertAccountSyncLeaseHeld] TO [cdp_UI];
GO

-- R2-H03/H05/H06/H12/M16 / R3-H05/H07/M09 / R4-H05/H06: Atomic lease-, binding-, generation-,
-- revision- and cursor-reset-fenced sync bookkeeping.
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
    @MinIntervalMinutes INT = 5,
    @ExpectedCursorResetRevision INT = NULL,
    @AllowUserOverride BIT = 1,
    @NotificationClaimSeconds INT = 120,
    @CheckConnectedAccountBinding BIT = 1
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
               CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
               CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
               CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @LiveOwner NVARCHAR(150);
        DECLARE @LiveExp DATETIMEOFFSET;
        DECLARE @LiveConfigRevision INT;
        DECLARE @LiveCursorResetRevision INT;
        DECLARE @LiveUserConnectedAccountID UNIQUEIDENTIFIER;
        DECLARE @LiveBgInterval INT;
        DECLARE @LiveReauthNotifiedAt DATETIMEOFFSET;
        DECLARE @LiveReauthEpisodeID UNIQUEIDENTIFIER;
        DECLARE @LiveReauthClaimExpiresAt DATETIMEOFFSET;
        DECLARE @LiveProviderRetryAfterUntil DATETIMEOFFSET;
        DECLARE @Found BIT = 0;

        SELECT @Found = 1,
               @LiveOwner = [SyncLeaseOwner],
               @LiveExp = [SyncLeaseExpiresAt],
               @LiveConfigRevision = [SyncConfigRevision],
               @LiveCursorResetRevision = [CursorResetRevision],
               @LiveUserConnectedAccountID = [UserConnectedAccountID],
               @LiveBgInterval = [BackgroundSyncIntervalMinutes],
               @LiveReauthNotifiedAt = [ReauthNotifiedAt],
               @LiveReauthEpisodeID = [ReauthEpisodeID],
               @LiveReauthClaimExpiresAt = [ReauthNotificationClaimExpiresAt],
               @LiveProviderRetryAfterUntil = [ProviderRetryAfterUntil]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();

        IF @Found = 0
        BEGIN
            EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
            IF @StartedTran = 1 COMMIT TRANSACTION;
            SELECT CAST(0 AS INT) AS [Committed],
                   N'NOT_FOUND' AS [Reason],
                   CAST(0 AS INT) AS [ShouldSendReauthNotification],
                   CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
                   CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
                   CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
            RETURN;
        END

        IF @LiveOwner IS NULL OR @LiveOwner <> @LeaseOwner OR @LiveExp IS NULL OR @LiveExp <= @Now
        BEGIN
            EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
            IF @StartedTran = 1 COMMIT TRANSACTION;
            SELECT CAST(0 AS INT) AS [Committed],
                   N'LEASE_LOST' AS [Reason],
                   CAST(0 AS INT) AS [ShouldSendReauthNotification],
                   CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
                   CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
                   CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
            RETURN;
        END

        IF @CheckConnectedAccountBinding = 1
           AND (
                (@ExpectedConnectedAccountID IS NOT NULL AND (@LiveUserConnectedAccountID IS NULL OR @LiveUserConnectedAccountID <> @ExpectedConnectedAccountID))
                OR (@ExpectedConnectedAccountID IS NULL AND @LiveUserConnectedAccountID IS NOT NULL)
           )
        BEGIN
            EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
            IF @StartedTran = 1 COMMIT TRANSACTION;
            SELECT CAST(0 AS INT) AS [Committed],
                   N'BINDING_CHANGED' AS [Reason],
                   CAST(0 AS INT) AS [ShouldSendReauthNotification],
                   CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
                   CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
                   CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
            RETURN;
        END

        -- R4-H06: Lock UserConnectedAccount row in strict lock order (InboxAccount -> UserConnectedAccount)
        -- and enforce generation verification across ALL outcomes (success, error, and reauth).
        DECLARE @LiveUcaStatus NVARCHAR(50) = NULL;
        DECLARE @LiveUcaConnectedAt DATETIMEOFFSET = NULL;
        IF @LiveUserConnectedAccountID IS NOT NULL
        BEGIN
            SELECT @LiveUcaStatus = [Status],
                   @LiveUcaConnectedAt = [ConnectedAt]
            FROM [${flyway:defaultSchema}].[UserConnectedAccount] WITH (UPDLOCK, ROWLOCK)
            WHERE [ID] = @LiveUserConnectedAccountID;

            IF @LiveUcaStatus = N'Connected'
               AND @LiveUcaConnectedAt IS NOT NULL
               AND (
                    (@ExpectedConnectedAt IS NOT NULL AND @LiveUcaConnectedAt >= DATEADD(MILLISECOND, 1, @ExpectedConnectedAt))
                    OR (@ExpectedConnectedAt IS NULL AND @CheckConnectedAccountBinding = 1)
               )
            BEGIN
                EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
                IF @StartedTran = 1 COMMIT TRANSACTION;
                SELECT CAST(0 AS INT) AS [Committed],
                       N'RECONNECTED' AS [Reason],
                       CAST(0 AS INT) AS [ShouldSendReauthNotification],
                       CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
                       CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
                       CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
                RETURN;
            END
        END

        DECLARE @EffectiveCooldown DATETIMEOFFSET = CASE
            WHEN @ClearProviderRetryAfter = 1 THEN NULL
            WHEN @ProviderRetryAfterUntil IS NOT NULL AND (@LiveProviderRetryAfterUntil IS NULL OR @ProviderRetryAfterUntil > @LiveProviderRetryAfterUntil) THEN @ProviderRetryAfterUntil
            WHEN @LiveProviderRetryAfterUntil IS NOT NULL AND @LiveProviderRetryAfterUntil > @Now THEN @LiveProviderRetryAfterUntil
            ELSE NULL
        END;

        DECLARE @ConfigChanged BIT = CASE WHEN @LiveConfigRevision <> @ExpectedConfigRevision THEN 1 ELSE 0 END;
        DECLARE @CursorResetChanged BIT = CASE
            WHEN @ExpectedCursorResetRevision IS NOT NULL AND @LiveCursorResetRevision <> @ExpectedCursorResetRevision THEN 1
            WHEN @ExpectedCursorResetRevision IS NULL AND @ConfigChanged = 1 AND @LiveCursorResetRevision > 0 THEN 1
            ELSE 0
        END;

        DECLARE @EffectiveNextSync DATETIMEOFFSET = NULL;
        DECLARE @ApplyNextSync BIT = 0;
        DECLARE @SafeMin INT = CASE WHEN @MinIntervalMinutes IS NULL OR @MinIntervalMinutes < 1 THEN 1 ELSE @MinIntervalMinutes END;
        DECLARE @SafeDef INT = CASE WHEN @FallbackIntervalMinutes IS NULL OR @FallbackIntervalMinutes < @SafeMin THEN @SafeMin ELSE @FallbackIntervalMinutes END;
        DECLARE @EffectiveMinutes INT = CASE
            WHEN @AllowUserOverride = 1 AND @LiveBgInterval IS NOT NULL AND @LiveBgInterval >= @SafeMin THEN @LiveBgInterval
            ELSE @SafeDef
        END;

        IF @EnterReauthEpisode = 1
        BEGIN
            SET @ApplyNextSync = 1;
            SET @EffectiveNextSync = NULL;
        END
        ELSE IF @CursorResetChanged = 1
        BEGIN
            SET @ApplyNextSync = 1;
            SET @EffectiveNextSync = CASE WHEN @EffectiveCooldown IS NOT NULL AND @EffectiveCooldown > @Now THEN @EffectiveCooldown ELSE NULL END;
        END
        ELSE IF @ConfigChanged = 1 AND @HealthStatus = N'Healthy'
        BEGIN
            SET @ApplyNextSync = 1;
            SET @EffectiveNextSync = DATEADD(MINUTE, @EffectiveMinutes, @Now);
            IF @EffectiveCooldown IS NOT NULL AND @EffectiveCooldown > @EffectiveNextSync
                SET @EffectiveNextSync = @EffectiveCooldown;
        END
        ELSE IF @UpdateNextBackgroundSyncAt = 1
        BEGIN
            SET @ApplyNextSync = 1;
            SET @EffectiveNextSync = @NextBackgroundSyncAt;
            IF @ConfigChanged = 1 AND @EffectiveNextSync IS NOT NULL
            BEGIN
                DECLARE @MinFloor DATETIMEOFFSET = DATEADD(MINUTE, @SafeMin, @Now);
                IF @EffectiveNextSync < @MinFloor SET @EffectiveNextSync = @MinFloor;
            END
            IF @EffectiveCooldown IS NOT NULL AND (@EffectiveNextSync IS NULL OR @EffectiveCooldown > @EffectiveNextSync)
                SET @EffectiveNextSync = @EffectiveCooldown;
        END

        DECLARE @EffClaimSec INT = ISNULL(@NotificationClaimSeconds, 120);
        DECLARE @SafeClaimSec INT = CASE
            WHEN @EffClaimSec < 30 THEN 30
            WHEN @EffClaimSec > 900 THEN 900
            ELSE @EffClaimSec
        END;
        DECLARE @EffectiveEpisodeID UNIQUEIDENTIFIER = NULL;
        DECLARE @NewClaimExpiresAt DATETIMEOFFSET = NULL;
        DECLARE @ShouldNotify BIT = 0;

        IF @EnterReauthEpisode = 1
        BEGIN
            IF @LiveReauthNotifiedAt IS NULL
            BEGIN
                SET @EffectiveEpisodeID = COALESCE(@LiveReauthEpisodeID, NEWID());
                IF @LiveReauthEpisodeID IS NULL OR @LiveReauthClaimExpiresAt IS NULL OR @LiveReauthClaimExpiresAt <= @Now
                BEGIN
                    SET @ShouldNotify = 1;
                    SET @NewClaimExpiresAt = DATEADD(SECOND, @SafeClaimSec, CAST(@Now AS DATETIMEOFFSET(3)));
                END
                ELSE
                BEGIN
                    SET @ShouldNotify = 0;
                    SET @NewClaimExpiresAt = @LiveReauthClaimExpiresAt;
                END
            END
            ELSE
            BEGIN
                SET @EffectiveEpisodeID = @LiveReauthEpisodeID;
                SET @ShouldNotify = 0;
                SET @NewClaimExpiresAt = NULL;
            END
        END

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [HealthStatus] = @HealthStatus,
            [LastSyncError] = CASE WHEN @UpdateLastSyncError = 1 THEN @LastSyncError ELSE [LastSyncError] END,
            [SyncCursorJSON] = CASE WHEN @UpdateCursor = 1 AND @CursorResetChanged = 0 THEN @SyncCursorJSON ELSE [SyncCursorJSON] END,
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
            [ReauthEpisodeID] = CASE
                WHEN @HealthStatus = N'Healthy' THEN NULL
                WHEN @EnterReauthEpisode = 1 THEN @EffectiveEpisodeID
                ELSE [ReauthEpisodeID]
            END,
            [ReauthNotificationClaimExpiresAt] = CASE
                WHEN @HealthStatus = N'Healthy' THEN NULL
                WHEN @EnterReauthEpisode = 1 THEN @NewClaimExpiresAt
                ELSE [ReauthNotificationClaimExpiresAt]
            END,
            [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] = @AccountID
          AND [SyncLeaseOwner] = @LeaseOwner
          AND [SyncLeaseExpiresAt] > @Now;

        DECLARE @Rows INT = @@ROWCOUNT;
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        IF @Rows > 0
            SELECT CAST(1 AS INT) AS [Committed],
                   N'OK' AS [Reason],
                   CAST(@ShouldNotify AS INT) AS [ShouldSendReauthNotification],
                   @EffectiveNextSync AS [ResultingNextBackgroundSyncAt],
                   @EffectiveEpisodeID AS [ReauthEpisodeID],
                   CASE WHEN @ShouldNotify = 1 THEN @NewClaimExpiresAt ELSE NULL END AS [ClaimExpiresAt];
        ELSE
            SELECT CAST(0 AS INT) AS [Committed],
                   N'LEASE_LOST' AS [Reason],
                   CAST(0 AS INT) AS [ShouldSendReauthNotification],
                   CAST(NULL AS DATETIMEOFFSET) AS [ResultingNextBackgroundSyncAt],
                   CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
                   CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxCommitAccountSyncBookkeeping] TO [cdp_UI];
GO

-- R3-H05 / R4-H05: Atomically claims exclusive delivery rights for a pending reauth notification
-- conditioned on optional @ExpectedEpisodeID and returning authoritative post-claim recipient/account state.
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxClaimReauthNotificationDelivery]
    @AccountID UNIQUEIDENTIFIER,
    @ClaimDurationSeconds INT = 120,
    @ExpectedEpisodeID UNIQUEIDENTIFIER = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Claimed],
               CAST(NULL AS UNIQUEIDENTIFIER) AS [ReauthEpisodeID],
               CAST(NULL AS DATETIMEOFFSET) AS [ClaimExpiresAt],
               CAST(NULL AS UNIQUEIDENTIFIER) AS [OwnerUserID],
               CAST(NULL AS NVARCHAR(255)) AS [DisplayLabel],
               CAST(NULL AS NVARCHAR(255)) AS [AddressOrHandle],
               CAST(NULL AS UNIQUEIDENTIFIER) AS [ChannelTypeID],
               CAST(NULL AS UNIQUEIDENTIFIER) AS [UserConnectedAccountID],
               CAST(NULL AS NVARCHAR(MAX)) AS [LastSyncError];
        RETURN;
    END

    DECLARE @EffClaimSeconds INT = ISNULL(@ClaimDurationSeconds, 120);
    DECLARE @SafeSeconds INT = CASE
        WHEN @EffClaimSeconds < 30 THEN 30
        WHEN @EffClaimSeconds > 900 THEN 900
        ELSE @EffClaimSeconds
    END;

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @Found BIT = 0;
        DECLARE @IsActive BIT = 0;
        DECLARE @Health NVARCHAR(30) = NULL;
        DECLARE @Pending BIT = 0;
        DECLARE @NotifiedAt DATETIMEOFFSET = NULL;
        DECLARE @ClaimExp DATETIMEOFFSET = NULL;
        DECLARE @EpisodeID UNIQUEIDENTIFIER = NULL;
        DECLARE @OwnerUserID UNIQUEIDENTIFIER = NULL;
        DECLARE @DisplayLabel NVARCHAR(255) = NULL;
        DECLARE @AddressOrHandle NVARCHAR(255) = NULL;
        DECLARE @ChannelTypeID UNIQUEIDENTIFIER = NULL;
        DECLARE @UcaID UNIQUEIDENTIFIER = NULL;
        DECLARE @LastSyncError NVARCHAR(MAX) = NULL;
        DECLARE @EpConnAt DATETIMEOFFSET = NULL;

        SELECT @Found = 1,
               @IsActive = [IsActive],
               @Health = [HealthStatus],
               @Pending = [ReauthNotificationPending],
               @NotifiedAt = [ReauthNotifiedAt],
               @ClaimExp = [ReauthNotificationClaimExpiresAt],
               @EpisodeID = [ReauthEpisodeID],
               @OwnerUserID = [OwnerUserID],
               @DisplayLabel = [DisplayLabel],
               @AddressOrHandle = [AddressOrHandle],
               @ChannelTypeID = [ChannelTypeID],
               @UcaID = [UserConnectedAccountID],
               @LastSyncError = [LastSyncError],
               @EpConnAt = [LastReauthEpisodeConnectedAt]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @Claimed INT = 0;
        DECLARE @ResultEpisode UNIQUEIDENTIFIER = NULL;
        DECLARE @ResultExp DATETIMEOFFSET = NULL;

        IF @Found = 1
           AND @IsActive = 1
           AND @Health = N'Reauth Required'
           AND @Pending = 1
           AND @NotifiedAt IS NULL
           AND (@ExpectedEpisodeID IS NULL OR @EpisodeID = @ExpectedEpisodeID)
           AND (@ClaimExp IS NULL OR @ClaimExp <= @Now)
        BEGIN
            DECLARE @Reconnected BIT = 0;
            IF @UcaID IS NOT NULL
            BEGIN
                DECLARE @UcaStatus NVARCHAR(50) = NULL;
                DECLARE @UcaConnAt DATETIMEOFFSET = NULL;
                SELECT @UcaStatus = [Status], @UcaConnAt = [ConnectedAt]
                FROM [${flyway:defaultSchema}].[UserConnectedAccount] WITH (UPDLOCK, ROWLOCK)
                WHERE [ID] = @UcaID;

                IF @UcaStatus = N'Connected'
                   AND @UcaConnAt IS NOT NULL
                   AND (@EpConnAt IS NULL OR @UcaConnAt >= DATEADD(MILLISECOND, 1, @EpConnAt))
                    SET @Reconnected = 1;
            END

            IF @Reconnected = 0
            BEGIN
                SET @ResultEpisode = COALESCE(@EpisodeID, NEWID());
                SET @ResultExp = DATEADD(SECOND, @SafeSeconds, CAST(@Now AS DATETIMEOFFSET(3)));

                UPDATE [${flyway:defaultSchema}].[InboxAccount]
                SET [ReauthEpisodeID] = @ResultEpisode,
                    [ReauthNotificationClaimExpiresAt] = @ResultExp,
                    [__mj_UpdatedAt] = GETUTCDATE()
                WHERE [ID] = @AccountID
                  AND [IsActive] = 1
                  AND [HealthStatus] = N'Reauth Required'
                  AND [ReauthNotificationPending] = 1
                  AND [ReauthNotifiedAt] IS NULL
                  AND (@ExpectedEpisodeID IS NULL OR [ReauthEpisodeID] = @ExpectedEpisodeID)
                  AND ([ReauthNotificationClaimExpiresAt] IS NULL OR [ReauthNotificationClaimExpiresAt] <= @Now);

                IF @@ROWCOUNT > 0
                    SET @Claimed = 1;
                ELSE
                BEGIN
                    SET @ResultEpisode = NULL;
                    SET @ResultExp = NULL;
                END
            END
        END

        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        SELECT @Claimed AS [Claimed],
               @ResultEpisode AS [ReauthEpisodeID],
               @ResultExp AS [ClaimExpiresAt],
               CASE WHEN @Claimed = 1 THEN @OwnerUserID ELSE NULL END AS [OwnerUserID],
               CASE WHEN @Claimed = 1 THEN @DisplayLabel ELSE NULL END AS [DisplayLabel],
               CASE WHEN @Claimed = 1 THEN @AddressOrHandle ELSE NULL END AS [AddressOrHandle],
               CASE WHEN @Claimed = 1 THEN @ChannelTypeID ELSE NULL END AS [ChannelTypeID],
               CASE WHEN @Claimed = 1 THEN @UcaID ELSE NULL END AS [UserConnectedAccountID],
               CASE WHEN @Claimed = 1 THEN @LastSyncError ELSE NULL END AS [LastSyncError];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimReauthNotificationDelivery] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimReauthNotificationDelivery] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimReauthNotificationDelivery] TO [cdp_UI];
GO

-- R4-H05: Transactional delivery-claim assertion executed inside the caller's active notification
-- transaction so an expired-claim worker waking up late can NEVER create a duplicate notification.
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxAssertReauthClaimHeld]
    @AccountID UNIQUEIDENTIFIER,
    @ExpectedEpisodeID UNIQUEIDENTIFIER,
    @ExpectedClaimExpiresAt DATETIMEOFFSET
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @ExpectedEpisodeID IS NULL OR @ExpectedClaimExpiresAt IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Held];
        RETURN;
    END

    DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
    DECLARE @Held INT = 0;
    DECLARE @UcaID UNIQUEIDENTIFIER = NULL;
    DECLARE @EpConnAt DATETIMEOFFSET = NULL;

    SELECT @Held = CASE
               WHEN [IsActive] = 1
                AND [HealthStatus] = N'Reauth Required'
                AND [ReauthNotificationPending] = 1
                AND [ReauthNotifiedAt] IS NULL
                AND [ReauthEpisodeID] = @ExpectedEpisodeID
                AND CAST([ReauthNotificationClaimExpiresAt] AS DATETIMEOFFSET(3)) = CAST(@ExpectedClaimExpiresAt AS DATETIMEOFFSET(3))
                AND [ReauthNotificationClaimExpiresAt] > @Now
               THEN 1
               ELSE 0
           END,
           @UcaID = [UserConnectedAccountID],
           @EpConnAt = [LastReauthEpisodeConnectedAt]
    FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
    WHERE [ID] = @AccountID;

    IF ISNULL(@Held, 0) = 1 AND @UcaID IS NOT NULL
    BEGIN
        DECLARE @UcaStatus NVARCHAR(50) = NULL;
        DECLARE @UcaConnAt DATETIMEOFFSET = NULL;
        SELECT @UcaStatus = [Status], @UcaConnAt = [ConnectedAt]
        FROM [${flyway:defaultSchema}].[UserConnectedAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @UcaID;

        IF @UcaStatus = N'Connected'
           AND @UcaConnAt IS NOT NULL
           AND (@EpConnAt IS NULL OR @UcaConnAt >= DATEADD(MILLISECOND, 1, @EpConnAt))
            SET @Held = 0;
    END

    SELECT ISNULL(@Held, 0) AS [Held];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertReauthClaimHeld] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertReauthClaimHeld] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxAssertReauthClaimHeld] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered]
    @AccountID UNIQUEIDENTIFIER,
    @ExpectedEpisodeID UNIQUEIDENTIFIER,
    @ExpectedConnectedAccountID UNIQUEIDENTIFIER = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL OR @ExpectedEpisodeID IS NULL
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

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @LockDummy UNIQUEIDENTIFIER;
        SELECT @LockDummy = [ID]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [ReauthNotifiedAt] = SYSDATETIMEOFFSET(),
            [ReauthNotificationPending] = 0,
            [ReauthNotificationClaimExpiresAt] = NULL,
            [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] = @AccountID
          AND [HealthStatus] = N'Reauth Required'
          AND [ReauthNotifiedAt] IS NULL
          AND [ReauthEpisodeID] = @ExpectedEpisodeID
          AND (@ExpectedConnectedAccountID IS NULL OR [UserConnectedAccountID] = @ExpectedConnectedAccountID);

        DECLARE @Rows INT = @@ROWCOUNT;
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        SELECT CASE WHEN @Rows > 0 THEN CAST(1 AS INT) ELSE CAST(0 AS INT) END AS [Marked];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxMarkReauthNotificationDelivered] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect]
    @AccountID UNIQUEIDENTIFIER,
    @ConnectedAccountID UNIQUEIDENTIFIER,
    @ExpectedEpisodeID UNIQUEIDENTIFIER = NULL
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

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @Found BIT = 0;
        DECLARE @LiveUcaID UNIQUEIDENTIFIER = NULL;
        DECLARE @LiveCooldown DATETIMEOFFSET = NULL;
        DECLARE @LiveEpisodeID UNIQUEIDENTIFIER = NULL;
        DECLARE @LiveEpisodeConnAt DATETIMEOFFSET = NULL;

        SELECT @Found = 1,
               @LiveUcaID = [UserConnectedAccountID],
               @LiveCooldown = [ProviderRetryAfterUntil],
               @LiveEpisodeID = [ReauthEpisodeID],
               @LiveEpisodeConnAt = [LastReauthEpisodeConnectedAt]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @ResetRows INT = 0;

        IF @Found = 1
           AND @LiveUcaID = @ConnectedAccountID
           AND (@ExpectedEpisodeID IS NULL OR @LiveEpisodeID IS NULL OR @LiveEpisodeID = @ExpectedEpisodeID)
        BEGIN
            DECLARE @UcaStatus NVARCHAR(50) = NULL;
            DECLARE @UcaConnectedAt DATETIMEOFFSET = NULL;
            SELECT @UcaStatus = [Status],
                   @UcaConnectedAt = [ConnectedAt]
            FROM [${flyway:defaultSchema}].[UserConnectedAccount] WITH (UPDLOCK, ROWLOCK)
            WHERE [ID] = @ConnectedAccountID;

            IF @UcaStatus = N'Connected'
               AND @UcaConnectedAt IS NOT NULL
               AND (@LiveEpisodeConnAt IS NULL OR @UcaConnectedAt >= DATEADD(MILLISECOND, 1, @LiveEpisodeConnAt))
            BEGIN
                DECLARE @NextSync DATETIMEOFFSET = CASE
                    WHEN @LiveCooldown IS NOT NULL AND @LiveCooldown > @Now THEN @LiveCooldown
                    ELSE NULL
                END;

                UPDATE [${flyway:defaultSchema}].[InboxAccount]
                SET [HealthStatus] = N'Healthy',
                    [LastSyncError] = NULL,
                    [ConsecutiveSyncErrors] = 0,
                    [ReauthNotifiedAt] = NULL,
                    [ReauthNotificationPending] = 0,
                    [LastReauthEpisodeConnectedAt] = NULL,
                    [ReauthEpisodeID] = NULL,
                    [ReauthNotificationClaimExpiresAt] = NULL,
                    [NextBackgroundSyncAt] = @NextSync,
                    [__mj_UpdatedAt] = GETUTCDATE()
                WHERE [ID] = @AccountID
                  AND [UserConnectedAccountID] = @ConnectedAccountID
                  AND ([HealthStatus] = N'Reauth Required' OR [ReauthNotificationPending] = 1 OR [ReauthNotifiedAt] IS NOT NULL OR [ReauthEpisodeID] IS NOT NULL)
                  AND (@ExpectedEpisodeID IS NULL OR [ReauthEpisodeID] IS NULL OR [ReauthEpisodeID] = @ExpectedEpisodeID);

                SET @ResetRows = @@ROWCOUNT;
            END
        END

        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;
        SELECT CASE WHEN @ResetRows > 0 THEN CAST(1 AS INT) ELSE CAST(0 AS INT) END AS [Reset];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxResetAccountAfterReconnect] TO [cdp_UI];
GO

-- R2-H12/M16 / R3-M08/M09 / R4-M11: Atomic revision-checked configuration update that computes
-- interval rescheduling directly from the live locked LastSyncedAt when requested.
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
    @NextBackgroundSyncAt DATETIMEOFFSET = NULL,
    @ExpectedConfigRevision INT = NULL,
    @RecalculateNextSyncFromInterval BIT = 0,
    @DefaultIntervalMinutes INT = 5,
    @MinIntervalMinutes INT = 1,
    @AllowUserOverride BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET LOCK_TIMEOUT 5000;

    IF @AccountID IS NULL
    BEGIN
        SELECT CAST(0 AS INT) AS [Updated],
               CAST(0 AS INT) AS [Conflict],
               CAST(0 AS INT) AS [SyncConfigRevision],
               CAST(0 AS INT) AS [CursorResetRevision],
               CAST(NULL AS DATETIMEOFFSET) AS [NextBackgroundSyncAt];
        RETURN;
    END

    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        SET @StartedTran = 1;
        BEGIN TRANSACTION;
    END

    BEGIN TRY
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 1;

        DECLARE @Found BIT = 0;
        DECLARE @LiveHealth NVARCHAR(30);
        DECLARE @LiveCooldown DATETIMEOFFSET;
        DECLARE @LiveConfigRevision INT;
        DECLARE @LiveCursorResetRevision INT;
        DECLARE @LiveNextSync DATETIMEOFFSET;
        DECLARE @LiveLastSyncedAt DATETIMEOFFSET;
        DECLARE @LiveBgInterval INT;

        SELECT @Found = 1,
               @LiveHealth = [HealthStatus],
               @LiveCooldown = [ProviderRetryAfterUntil],
               @LiveConfigRevision = [SyncConfigRevision],
               @LiveCursorResetRevision = [CursorResetRevision],
               @LiveNextSync = [NextBackgroundSyncAt],
               @LiveLastSyncedAt = [LastSyncedAt],
               @LiveBgInterval = [BackgroundSyncIntervalMinutes]
        FROM [${flyway:defaultSchema}].[InboxAccount] WITH (UPDLOCK, ROWLOCK)
        WHERE [ID] = @AccountID;

        IF @Found = 1 AND @ExpectedConfigRevision IS NOT NULL AND @LiveConfigRevision <> @ExpectedConfigRevision
        BEGIN
            EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
            IF @StartedTran = 1 COMMIT TRANSACTION;
            SELECT CAST(0 AS INT) AS [Updated],
                   CAST(1 AS INT) AS [Conflict],
                   @LiveConfigRevision AS [SyncConfigRevision],
                   @LiveCursorResetRevision AS [CursorResetRevision],
                   @LiveNextSync AS [NextBackgroundSyncAt];
            RETURN;
        END

        DECLARE @Now DATETIMEOFFSET = SYSDATETIMEOFFSET();
        DECLARE @ActiveCooldown DATETIMEOFFSET = CASE
            WHEN @LiveCooldown IS NOT NULL AND @LiveCooldown > @Now THEN @LiveCooldown
            ELSE NULL
        END;

        DECLARE @ShouldWriteNextSync BIT = CASE
            WHEN @LiveHealth = N'Reauth Required' THEN 0
            WHEN @ResetCursor = 1 OR @UpdateNextBackgroundSyncAt = 1 OR @RecalculateNextSyncFromInterval = 1 THEN 1
            ELSE 0
        END;

        DECLARE @EffectiveNextSync DATETIMEOFFSET = NULL;
        IF @ShouldWriteNextSync = 1
        BEGIN
            IF @ResetCursor = 1
            BEGIN
                SET @EffectiveNextSync = @ActiveCooldown;
            END
            ELSE IF @RecalculateNextSyncFromInterval = 1
            BEGIN
                DECLARE @SafeMin INT = CASE WHEN @MinIntervalMinutes IS NULL OR @MinIntervalMinutes < 1 THEN 1 ELSE @MinIntervalMinutes END;
                DECLARE @SafeDef INT = CASE WHEN @DefaultIntervalMinutes IS NULL OR @DefaultIntervalMinutes < @SafeMin THEN @SafeMin ELSE @DefaultIntervalMinutes END;
                DECLARE @TargetBgInterval INT = CASE WHEN @UpdateBgInterval = 1 THEN @BackgroundSyncIntervalMinutes ELSE @LiveBgInterval END;
                DECLARE @EffMinutes INT = CASE
                    WHEN @AllowUserOverride = 1 AND @TargetBgInterval IS NOT NULL AND @TargetBgInterval > 0 THEN
                        CASE
                            WHEN @TargetBgInterval < @SafeMin THEN @SafeMin
                            WHEN @TargetBgInterval > 1440 THEN 1440
                            ELSE @TargetBgInterval
                        END
                    ELSE @SafeDef
                END;
                DECLARE @BaseAnchor DATETIMEOFFSET = COALESCE(@LiveLastSyncedAt, @Now);
                SET @EffectiveNextSync = DATEADD(MINUTE, @EffMinutes, @BaseAnchor);
                IF @ActiveCooldown IS NOT NULL AND @ActiveCooldown > @EffectiveNextSync
                    SET @EffectiveNextSync = @ActiveCooldown;
            END
            ELSE
            BEGIN
                SET @EffectiveNextSync = CASE
                    WHEN @ActiveCooldown IS NOT NULL AND (@NextBackgroundSyncAt IS NULL OR @ActiveCooldown > @NextBackgroundSyncAt) THEN @ActiveCooldown
                    ELSE @NextBackgroundSyncAt
                END;
            END
        END

        DECLARE @Updated TABLE (
            [SyncConfigRevision] INT,
            [CursorResetRevision] INT,
            [NextBackgroundSyncAt] DATETIMEOFFSET
        );

        UPDATE [${flyway:defaultSchema}].[InboxAccount]
        SET [SyncPolicyJSON] = CASE WHEN @UpdateSyncPolicy = 1 THEN @SyncPolicyJSON ELSE [SyncPolicyJSON] END,
            [SyncCursorJSON] = CASE WHEN @ResetCursor = 1 THEN NULL ELSE [SyncCursorJSON] END,
            [BackgroundSyncIntervalMinutes] = CASE WHEN @UpdateBgInterval = 1 THEN @BackgroundSyncIntervalMinutes ELSE [BackgroundSyncIntervalMinutes] END,
            [IsActive] = CASE WHEN @UpdateIsActive = 1 THEN @IsActive ELSE [IsActive] END,
            [NextBackgroundSyncAt] = CASE WHEN @ShouldWriteNextSync = 1 THEN @EffectiveNextSync ELSE [NextBackgroundSyncAt] END,
            [SyncConfigRevision] = [SyncConfigRevision] + 1,
            [CursorResetRevision] = [CursorResetRevision] + CASE WHEN @ResetCursor = 1 THEN 1 ELSE 0 END,
            [__mj_UpdatedAt] = GETUTCDATE()
        OUTPUT INSERTED.[SyncConfigRevision], INSERTED.[CursorResetRevision], INSERTED.[NextBackgroundSyncAt]
          INTO @Updated ([SyncConfigRevision], [CursorResetRevision], [NextBackgroundSyncAt])
        WHERE [ID] = @AccountID;

        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 COMMIT TRANSACTION;

        IF EXISTS (SELECT 1 FROM @Updated)
            SELECT CAST(1 AS INT) AS [Updated],
                   CAST(0 AS INT) AS [Conflict],
                   [SyncConfigRevision],
                   [CursorResetRevision],
                   [NextBackgroundSyncAt]
            FROM @Updated;
        ELSE
            SELECT CAST(0 AS INT) AS [Updated],
                   CAST(0 AS INT) AS [Conflict],
                   CAST(0 AS INT) AS [SyncConfigRevision],
                   CAST(0 AS INT) AS [CursorResetRevision],
                   CAST(NULL AS DATETIMEOFFSET) AS [NextBackgroundSyncAt];
    END TRY
    BEGIN CATCH
        EXEC sys.sp_set_session_context @key = N'mj_inbox_op_write', @value = 0;
        IF @StartedTran = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxUpdateAccountSyncConfig] TO [cdp_UI];
GO

-- R4-H07: Database-enforced invariant preventing generic CRUD (spUpdateInboxAccount) from overwriting
-- live operational HealthStatus and ensuring generic policy/activation updates increment SyncConfigRevision.
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[TR_InboxAccount_GuardOperationalUpdate]
ON [${flyway:defaultSchema}].[InboxAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL() > 1 RETURN;
    IF ISNULL(TRY_CAST(SESSION_CONTEXT(N'mj_inbox_op_write') AS INT), 0) = 1 RETURN;

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON d.[ID] = i.[ID]
        WHERE ISNULL(i.[HealthStatus], N'') <> ISNULL(d.[HealthStatus], N'')
           OR ISNULL(i.[SyncPolicyJSON], N'') <> ISNULL(d.[SyncPolicyJSON], N'')
           OR i.[IsActive] <> d.[IsActive]
           OR ISNULL(i.[BackgroundSyncIntervalMinutes], -1) <> ISNULL(d.[BackgroundSyncIntervalMinutes], -1)
    )
    BEGIN
        UPDATE t
        SET [HealthStatus] = d.[HealthStatus],
            [SyncConfigRevision] = CASE
                WHEN (
                    ISNULL(i.[SyncPolicyJSON], N'') <> ISNULL(d.[SyncPolicyJSON], N'')
                    OR i.[IsActive] <> d.[IsActive]
                    OR ISNULL(i.[BackgroundSyncIntervalMinutes], -1) <> ISNULL(d.[BackgroundSyncIntervalMinutes], -1)
                ) AND i.[SyncConfigRevision] = d.[SyncConfigRevision]
                THEN d.[SyncConfigRevision] + 1
                ELSE t.[SyncConfigRevision]
            END
        FROM [${flyway:defaultSchema}].[InboxAccount] t
        INNER JOIN inserted i ON i.[ID] = t.[ID]
        INNER JOIN deleted d ON d.[ID] = t.[ID];
    END
END;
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

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Immutable UUID identifying the active Reauth Required episode for idempotent once-only delivery and reconnect fencing (NULL when healthy).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ReauthEpisodeID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Expiring UTC delivery claim timestamp preventing overlapping workers from sending duplicate reauth notifications for the same episode.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'ReauthNotificationClaimExpiresAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Monotonic counter incremented strictly on explicit SyncCursorJSON resets so interval-only config edits never confuse a first-sync null cursor with a reset.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'InboxAccount',
    @level2type = N'COLUMN', @level2name = N'CursorResetRevision';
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9c4080f4-7265-4283-89fb-82671327514f' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ReauthEpisodeID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         ([ID],[EntityID],[Sequence],[Name],[DisplayName],[Description],[Type],[Length],[Precision],[Scale],[AllowsNull],[DefaultValue],[AutoIncrement],[AllowUpdateAPI],[IsVirtual],[IsComputed],[RelatedEntityID],[RelatedEntityFieldName],[IsNameField],[IncludeInUserSearchAPI],[IncludeRelatedEntityNameFieldInBaseView],[DefaultInView],[IsPrimaryKey],[IsUnique],[RelatedEntityDisplayType],[__mj_CreatedAt],[__mj_UpdatedAt])
         VALUES
         ('9c4080f4-7265-4283-89fb-82671327514f','732C52C9-E214-4011-9292-83C0BFBEB87D',(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),'ReauthEpisodeID','Reauth Episode ID','Immutable UUID identifying the active Reauth Required episode for idempotent once-only delivery and reconnect fencing (NULL when healthy).','uniqueidentifier',16,0,0,1,NULL,0,0,0,0,NULL,NULL,0,0,0,0,0,0,'Search',GETUTCDATE(),GETUTCDATE())
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '78d61235-c568-4129-ac91-deac9aa179fe' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'ReauthNotificationClaimExpiresAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         ([ID],[EntityID],[Sequence],[Name],[DisplayName],[Description],[Type],[Length],[Precision],[Scale],[AllowsNull],[DefaultValue],[AutoIncrement],[AllowUpdateAPI],[IsVirtual],[IsComputed],[RelatedEntityID],[RelatedEntityFieldName],[IsNameField],[IncludeInUserSearchAPI],[IncludeRelatedEntityNameFieldInBaseView],[DefaultInView],[IsPrimaryKey],[IsUnique],[RelatedEntityDisplayType],[__mj_CreatedAt],[__mj_UpdatedAt])
         VALUES
         ('78d61235-c568-4129-ac91-deac9aa179fe','732C52C9-E214-4011-9292-83C0BFBEB87D',(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),'ReauthNotificationClaimExpiresAt','Reauth Notification Claim Expires At','Expiring UTC delivery claim timestamp preventing overlapping workers from sending duplicate reauth notifications for the same episode.','datetimeoffset',10,34,7,1,NULL,0,0,0,0,NULL,NULL,0,0,0,0,0,0,'Search',GETUTCDATE(),GETUTCDATE())
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '90751aeb-ff3f-4a51-9c99-2935de4d57da' OR (EntityID = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND Name = 'CursorResetRevision')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         ([ID],[EntityID],[Sequence],[Name],[DisplayName],[Description],[Type],[Length],[Precision],[Scale],[AllowsNull],[DefaultValue],[AutoIncrement],[AllowUpdateAPI],[IsVirtual],[IsComputed],[RelatedEntityID],[RelatedEntityFieldName],[IsNameField],[IncludeInUserSearchAPI],[IncludeRelatedEntityNameFieldInBaseView],[DefaultInView],[IsPrimaryKey],[IsUnique],[RelatedEntityDisplayType],[__mj_CreatedAt],[__mj_UpdatedAt])
         VALUES
         ('90751aeb-ff3f-4a51-9c99-2935de4d57da','732C52C9-E214-4011-9292-83C0BFBEB87D',(SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'),'CursorResetRevision','Cursor Reset Revision','Monotonic counter incremented strictly on explicit SyncCursorJSON resets so interval-only config edits never confuse a first-sync null cursor with a reset.','int',4,10,0,0,'((0))',0,0,0,0,NULL,NULL,0,0,0,0,0,0,'Search',GETUTCDATE(),GETUTCDATE())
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
      N'ReauthEpisodeID',
      N'ReauthNotificationClaimExpiresAt',
      N'SyncConfigRevision',
      N'CursorResetRevision',
      N'ProviderRetryAfterUntil',
      N'BackgroundSyncIntervalMinutes',
      N'SyncCursorJSON',
      N'LastSyncError',
      N'LastSyncedAt'
  );

UPDATE [${flyway:defaultSchema}].[EntityField]
SET [IncludeInGeneratedForm] = 0
WHERE [EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND [Name] IN (
      N'SyncLeaseOwner',
      N'SyncLeaseExpiresAt',
      N'ReauthNotificationPending',
      N'LastReauthEpisodeConnectedAt',
      N'ReauthEpisodeID',
      N'ReauthNotificationClaimExpiresAt',
      N'SyncConfigRevision',
      N'CursorResetRevision',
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

GO

/* Create/Update Stored Procedures for MJ: Inbox Accounts (AllowUpdateAPI = 0 operational fields excluded — R3-M02) */
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateInboxAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateInboxAccount]
    @ID uniqueidentifier = NULL,
    @ChannelTypeID uniqueidentifier,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @AccountScope nvarchar(30) = NULL,
    @DisplayLabel nvarchar(200),
    @AddressOrHandle_Clear bit = 0,
    @AddressOrHandle nvarchar(320) = NULL,
    @SyncPolicyJSON_Clear bit = 0,
    @SyncPolicyJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(30) = NULL,
    @IsActive bit = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER);

    IF @ID IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[InboxAccount]
            (
                [ID],
                [ChannelTypeID],
                [OwnerUserID],
                [UserConnectedAccountID],
                [CredentialID],
                [AccountScope],
                [DisplayLabel],
                [AddressOrHandle],
                [SyncPolicyJSON],
                [HealthStatus],
                [IsActive],
                [AgentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ChannelTypeID,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                ISNULL(@AccountScope, 'Personal'),
                @DisplayLabel,
                CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, NULL) END,
                CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                ISNULL(@IsActive, 1),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END
            );
    END
    ELSE
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[InboxAccount]
            (
                [ChannelTypeID],
                [OwnerUserID],
                [UserConnectedAccountID],
                [CredentialID],
                [AccountScope],
                [DisplayLabel],
                [AddressOrHandle],
                [SyncPolicyJSON],
                [HealthStatus],
                [IsActive],
                [AgentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ChannelTypeID,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                ISNULL(@AccountScope, 'Personal'),
                @DisplayLabel,
                CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, NULL) END,
                CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                ISNULL(@IsActive, 1),
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END
            );
    END

    SELECT * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow);
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] FROM [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] TO [cdp_UI];
GO

IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateInboxAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateInboxAccount]
    @ID uniqueidentifier,
    @ChannelTypeID uniqueidentifier = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @AccountScope nvarchar(30) = NULL,
    @DisplayLabel nvarchar(200) = NULL,
    @AddressOrHandle_Clear bit = 0,
    @AddressOrHandle nvarchar(320) = NULL,
    @SyncPolicyJSON_Clear bit = 0,
    @SyncPolicyJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(30) = NULL,
    @IsActive bit = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [${flyway:defaultSchema}].[InboxAccount]
    SET
        [ChannelTypeID] = ISNULL(@ChannelTypeID, [ChannelTypeID]),
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [CredentialID] = CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, [CredentialID]) END,
        [AccountScope] = ISNULL(@AccountScope, [AccountScope]),
        [DisplayLabel] = ISNULL(@DisplayLabel, [DisplayLabel]),
        [AddressOrHandle] = CASE WHEN @AddressOrHandle_Clear = 1 THEN NULL ELSE ISNULL(@AddressOrHandle, [AddressOrHandle]) END,
        [SyncPolicyJSON] = CASE WHEN @SyncPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@SyncPolicyJSON, [SyncPolicyJSON]) END,
        [HealthStatus] = ISNULL(@HealthStatus, [HealthStatus]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [AgentID] = CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, [AgentID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID;

    IF @@ROWCOUNT = 0
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE 1=0;
    ELSE
        SELECT * FROM [${flyway:defaultSchema}].[vwInboxAccounts] WHERE [ID] = @ID;
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] FROM [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] TO [cdp_UI];
GO
