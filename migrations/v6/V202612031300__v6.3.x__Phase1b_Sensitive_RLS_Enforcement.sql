-- =============================================================================
-- Wave 3 (Phase 1b): Database-Level Row-Level Security Prerequisites (W1)
--
-- Ships ONLY the database prerequisites required before enabling DB-level RLS:
-- 1. Provisions the mj_rls_bypass database role (for dedicated CodeGen/migration
--    logins; note SQL Server 'dbo' cannot be added to user-defined roles).
-- 2. Creates genuinely missing composite indexes needed by the 14 Master Plan
--    §5.2 sensitive-entity RLS predicates (created BEFORE DML for PG parity).
-- 3. Ensures the built-in System role exists and is assigned to the System user
--    so scheduled jobs and internal server routines remain exempt through roles.
--
-- Security policies and predicate functions are NOT created unconditionally in
-- this migration; they are reconciled (created or dropped) by `mj rls reconcile`
-- / `mj codegen` according to `rlsEnforcement.mode` in `mj.config.cjs` (W1).
-- =============================================================================

IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NULL
BEGIN
    CREATE ROLE [mj_rls_bypass];
END
GO

-- Least-privilege loginless user for trgConversationDetail_AssignSequence so Sequence calculation
-- (MAX(Sequence) across all rows of the conversation) and the trigger's self-UPDATE on inserted rows
-- run outside the caller's RLS UPDATE/SELECT predicates (e.g. an Edit-sharee inserting a UserID NULL
-- agent reply) while the caller's INSERT still passes fn_rls_ConversationDetail_create normally.
IF DATABASE_PRINCIPAL_ID(N'mj_rls_trigger_exec') IS NULL
BEGIN
    CREATE USER [mj_rls_trigger_exec] WITHOUT LOGIN;
END
GO
ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_trigger_exec];
GRANT SELECT, UPDATE ON [${flyway:defaultSchema}].[ConversationDetail] TO [mj_rls_trigger_exec];
GO

-- Genuinely missing composite RLS filter/join indexes (pre-existing FK/PK indexes excluded)
CREATE NONCLUSTERED INDEX [IDX_RLS_AIAgentRun_ConversationID_UserID] ON [${flyway:defaultSchema}].[AIAgentRun] ([ConversationID], [UserID]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_AIAgentRunStep_AgentRunID_StepType_TargetLogID] ON [${flyway:defaultSchema}].[AIAgentRunStep] ([AgentRunID], [StepType], [TargetLogID]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_LinkedEntityID_ProjectID_TypeID_UserID_AnchorType_ParentID] ON [${flyway:defaultSchema}].[Conversation] ([LinkedEntityID], [ProjectID], [TypeID], [UserID], [AnchorType], [ParentID]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ConversationBranch_ConversationID_UserID] ON [${flyway:defaultSchema}].[ConversationBranch] ([ConversationID], [UserID]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ConversationDetail_ConversationID_UserID_UserRating] ON [${flyway:defaultSchema}].[ConversationDetail] ([ConversationID], [UserID], [UserRating]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ConversationDetail_UserRating] ON [${flyway:defaultSchema}].[ConversationDetail] ([UserRating]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_EntityPermission_CanRead_RoleID_Type] ON [${flyway:defaultSchema}].[EntityPermission] ([CanRead], [RoleID], [Type]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ResourcePermission_PermissionLevel_ResourceTypeID_RoleID_Status_Type_UserID_EndSharingAt_StartSharingAt] ON [${flyway:defaultSchema}].[ResourcePermission] ([PermissionLevel], [ResourceTypeID], [RoleID], [Status], [Type], [UserID], [EndSharingAt], [StartSharingAt]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ResourcePermission_ResourceTypeID_RoleID_Status_Type_UserID_EndSharingAt_StartSharingAt] ON [${flyway:defaultSchema}].[ResourcePermission] ([ResourceTypeID], [RoleID], [Status], [Type], [UserID], [EndSharingAt], [StartSharingAt]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_UserRole_RoleID_UserID] ON [${flyway:defaultSchema}].[UserRole] ([RoleID], [UserID]);
GO

-- W4 benchmark-driven indexes: fast owner conversation pagination, filtered rated-detail lookup,
-- and ResourcePermission record seek
CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_UserID_CreatedAt] ON [${flyway:defaultSchema}].[Conversation] ([UserID], [__mj_CreatedAt] DESC);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ConversationDetail_Rated_ConversationID] ON [${flyway:defaultSchema}].[ConversationDetail] ([ConversationID]) WHERE [UserRating] IS NOT NULL;
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_ResourcePermission_Type_Status_RecordID] ON [${flyway:defaultSchema}].[ResourcePermission] ([ResourceTypeID], [Status], [ResourceRecordID]) INCLUDE ([Type], [UserID], [RoleID], [StartSharingAt], [EndSharingAt]);
GO

-- W4 SQL Server trigger plan + RLS context guard:
-- 1. WITH EXECUTE AS N'mj_rls_trigger_exec' (a loginless member of [mj_rls_bypass] granted only
--    SELECT, UPDATE on ConversationDetail) ensures MAX(Sequence) spans ALL rows of the conversation
--    (not only caller-visible rows) and prevents the self-UPDATE on newly inserted rows from failing
--    the caller's UPDATE RLS block predicate (e.g., an Edit-sharee inserting a UserID=NULL agent reply).
--    The caller's INSERT still executes under the caller's RLS CREATE block predicate before this trigger.
-- 2. WITH (FORCESEEK) + setting __mj_UpdatedAt avoids the 500k-row full scan and redundant AFTER UPDATE
--    trigger cascade (measured 19,024ms -> 6.3ms at 500k rows).
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetail_AssignSequence]
ON [${flyway:defaultSchema}].[ConversationDetail]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted)
        RETURN;

    DECLARE @conv UNIQUEIDENTIFIER;
    DECLARE @lockResult INT;
    DECLARE conv_cursor CURSOR LOCAL FAST_FORWARD FOR
        SELECT DISTINCT [ConversationID] FROM inserted ORDER BY [ConversationID];
    OPEN conv_cursor;
    FETCH NEXT FROM conv_cursor INTO @conv;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        DECLARE @resource NVARCHAR(255) = N'ConvDetailSeq:' + CONVERT(char(36), @conv);
        EXEC @lockResult = sp_getapplock
            @Resource    = @resource,
            @LockMode    = 'Exclusive',
            @LockOwner   = 'Transaction',
            @LockTimeout = 30000;
        IF @lockResult < 0
        BEGIN
            CLOSE conv_cursor; DEALLOCATE conv_cursor;
            RAISERROR(N'trgConversationDetail_AssignSequence: could not acquire the per-conversation sequence lock (%s) within 30s — another writer to this conversation appears wedged.', 16, 1, @resource);
            ROLLBACK TRANSACTION;
            RETURN;
        END
        FETCH NEXT FROM conv_cursor INTO @conv;
    END
    CLOSE conv_cursor; DEALLOCATE conv_cursor;

    ;WITH batch AS (
        SELECT i.[ID], i.[ConversationID],
               ROW_NUMBER() OVER (PARTITION BY i.[ConversationID]
                                  ORDER BY i.[__mj_CreatedAt] ASC, i.[ID] ASC) AS rn
        FROM inserted i
    ),
    existing AS (
        SELECT cd.[ConversationID], MAX(cd.[Sequence]) AS MaxSeq
        FROM [${flyway:defaultSchema}].[ConversationDetail] cd WITH (READPAST)
        WHERE cd.[ConversationID] IN (SELECT DISTINCT [ConversationID] FROM inserted)
          AND cd.[ID] NOT IN (SELECT [ID] FROM inserted)
        GROUP BY cd.[ConversationID]
    )
    UPDATE cd
        SET cd.[Sequence] = ISNULL(e.MaxSeq, 0) + b.rn,
            cd.[__mj_UpdatedAt] = GETUTCDATE()
    FROM [${flyway:defaultSchema}].[ConversationDetail] cd WITH (FORCESEEK)
    JOIN batch b      ON b.[ID] = cd.[ID]
    LEFT JOIN existing e ON e.[ConversationID] = b.[ConversationID];
END
GO

IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Role] WHERE [ID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1')
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[Role] ([ID], [Name], [Description])
    VALUES (
        'D372EE5D-E56D-472C-B2E7-3D26B81548C1',
        N'System',
        N'Built-in internal server service role assigned only to the System user so scheduled jobs, migrations, and internal engine routines remain exempt from user-scoped Row-Level Security without granting human roles ambient access.'
    );
END
GO

IF EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] WHERE [ID] = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')
   AND NOT EXISTS (
       SELECT 1 FROM [${flyway:defaultSchema}].[UserRole]
       WHERE [UserID] = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'
         AND [RoleID] = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
   )
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[UserRole] ([ID], [UserID], [RoleID])
    VALUES (
        '74959F13-FC0C-498B-8420-34124AD29B37',
        'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
        'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
    );
END
GO
