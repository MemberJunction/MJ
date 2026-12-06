-- =============================================================================
-- Ownership Trigger Alignment, Soft-Delete for Conversations, and Hardening
-- (Post-Merge Fixes F1, F2, F3)
--
-- F1 (R6): Enable MJ Core soft-delete (DeleteType = 'Soft', __mj_DeletedAt) on
--   MJ: Conversations so owner deletes retain the conversation shell and detach
--   surviving AIAgentRun records (ConversationID -> NULL) while CascadeDeletes
--   continues to clean up child conversation rows inside an atomic transaction.
--   Inline UPDATE Entity is required here because the baked vwConversations and
--   spDeleteConversation definitions below depend on DeleteType = 'Soft'. Align
--   AIAgentRun and NotetakerSession triggers so caller-owned detach (own X -> NULL)
--   and caller-owned initial bind (NULL -> own active X) succeed while direct
--   X -> Y reassignment and cross-owner bind/detach are rejected.
-- F2: Explicitly reject primary-key ID modifications in all 18 SQL Server
--   ownership triggers, and restrict __mj_DeletedAt mutations on Conversation
--   to the conversation owner (or bypass/System) for all conversations.
-- F3: Gate all 18 triggers via fn_mj_rls_is_table_enforced (WITH EXECUTE AS
--   OWNER) after bypass/db_owner/System short-circuiting so triggers remain
--   inert when no sp_rls_* policy is enabled on the table and evaluate policy
--   state reliably across all database principals (requires a valid database
--   owner principal so EXECUTE AS OWNER succeeds).
-- =============================================================================

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- F1 (R6): Add MJ Core soft-delete timestamp column and enable DeleteType = 'Soft' on MJ: Conversations
ALTER TABLE [${flyway:defaultSchema}].[Conversation]
    ADD [__mj_DeletedAt] DATETIMEOFFSET NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows are hidden from vwConversations while the conversation shell is retained for observability.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Conversation',
    @level2type = N'COLUMN', @level2name = N'__mj_DeletedAt';
GO

UPDATE [${flyway:defaultSchema}].[Entity]
   SET [DeleteType] = N'Soft'
 WHERE [Name] = N'MJ: Conversations';
GO

-- F1 (R6) + F6: Filtered covering index keeping active conversation list queries on an Index Seek
-- now that vwConversations filters WHERE __mj_DeletedAt IS NULL.
SET QUOTED_IDENTIFIER ON;
GO
CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_UserID_CreatedAt_Active]
    ON [${flyway:defaultSchema}].[Conversation] ([UserID], [__mj_CreatedAt] DESC)
    INCLUDE ([Name], [AnchorType], [LinkedEntityID], [LinkedRecordID], [TypeID], [ParentID], [ProjectID], [__mj_DeletedAt])
    WHERE ([__mj_DeletedAt] IS NULL);
GO

-- F3: Catalog helper (WITH EXECUTE AS OWNER) returning 1 iff an enabled MJ RLS
-- security policy (sp_rls_*) targets the specified table in the MJ core schema. Running as
-- OWNER ensures least-privilege logins without VIEW DEFINITION still evaluate
-- live RLS policy state accurately.
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](@TableName NVARCHAR(128))
RETURNS BIT
WITH EXECUTE AS OWNER
AS
BEGIN
    DECLARE @policyCount INT = (
        SELECT COUNT(*)
        FROM sys.security_policies sp
        INNER JOIN sys.security_predicates pred ON pred.object_id = sp.object_id
        INNER JOIN sys.tables t ON t.object_id = pred.target_object_id
        INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE sp.is_enabled = 1
          AND sp.name LIKE N'sp_rls_%'
          AND s.name = N'${flyway:defaultSchema}'
          AND t.name = @TableName
    );
    RETURN CASE WHEN @policyCount > 0 THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END;
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced] TO PUBLIC;
GO

-- 1. Conversation: immutable ID, UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID;
--    owner-only __mj_DeletedAt (soft-delete/restore) across all conversations (F2/B2);
--    non-owner field-anchored updates restricted to resolution/status columns only.
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversation_ImmutableOwnership]
ON [${flyway:defaultSchema}].[Conversation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(
            N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,',
            N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N','
          ) > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'Conversation') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on Conversation cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (i.[TypeID] <> d.[TypeID] OR (i.[TypeID] IS NULL AND d.[TypeID] IS NOT NULL) OR (i.[TypeID] IS NOT NULL AND d.[TypeID] IS NULL))
           OR (i.[AnchorType] <> d.[AnchorType] OR (i.[AnchorType] IS NULL AND d.[AnchorType] IS NOT NULL) OR (i.[AnchorType] IS NOT NULL AND d.[AnchorType] IS NULL))
           OR (i.[LinkedEntityID] <> d.[LinkedEntityID] OR (i.[LinkedEntityID] IS NULL AND d.[LinkedEntityID] IS NOT NULL) OR (i.[LinkedEntityID] IS NOT NULL AND d.[LinkedEntityID] IS NULL))
           OR (i.[LinkedRecordID] <> d.[LinkedRecordID] OR (i.[LinkedRecordID] IS NULL AND d.[LinkedRecordID] IS NOT NULL) OR (i.[LinkedRecordID] IS NOT NULL AND d.[LinkedRecordID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or anchor columns on Conversation cannot be modified.', 1;
    END

    DECLARE @callerUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));

    -- F2 (B2): Soft-delete and restore (__mj_DeletedAt) are restricted to the conversation owner across ALL conversations.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[__mj_DeletedAt] <> d.[__mj_DeletedAt]
               OR (i.[__mj_DeletedAt] IS NULL AND d.[__mj_DeletedAt] IS NOT NULL)
               OR (i.[__mj_DeletedAt] IS NOT NULL AND d.[__mj_DeletedAt] IS NULL))
          AND LOWER(CONVERT(NVARCHAR(36), d.[UserID])) <> @callerUserId
    )
    BEGIN
        THROW 51002, N'Only the conversation owner may soft-delete or restore a Conversation.', 1;
    END

    -- On field-anchored conversations, non-owners may only update resolution/status columns.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[AnchorType] = N'Field'
          AND LOWER(CONVERT(NVARCHAR(36), d.[UserID])) <> @callerUserId
          AND (
              (i.[Name] <> d.[Name] OR (i.[Name] IS NULL AND d.[Name] IS NOT NULL) OR (i.[Name] IS NOT NULL AND d.[Name] IS NULL))
              OR (i.[Description] <> d.[Description] OR (i.[Description] IS NULL AND d.[Description] IS NOT NULL) OR (i.[Description] IS NOT NULL AND d.[Description] IS NULL))
              OR (i.[ExternalID] <> d.[ExternalID] OR (i.[ExternalID] IS NULL AND d.[ExternalID] IS NOT NULL) OR (i.[ExternalID] IS NOT NULL AND d.[ExternalID] IS NULL))
              OR (i.[IsArchived] <> d.[IsArchived] OR (i.[IsArchived] IS NULL AND d.[IsArchived] IS NOT NULL) OR (i.[IsArchived] IS NOT NULL AND d.[IsArchived] IS NULL))
              OR (i.[IsPinned] <> d.[IsPinned] OR (i.[IsPinned] IS NULL AND d.[IsPinned] IS NOT NULL) OR (i.[IsPinned] IS NOT NULL AND d.[IsPinned] IS NULL))
              OR (i.[ProjectID] <> d.[ProjectID] OR (i.[ProjectID] IS NULL AND d.[ProjectID] IS NOT NULL) OR (i.[ProjectID] IS NOT NULL AND d.[ProjectID] IS NULL))
              OR (i.[ParentID] <> d.[ParentID] OR (i.[ParentID] IS NULL AND d.[ParentID] IS NOT NULL) OR (i.[ParentID] IS NOT NULL AND d.[ParentID] IS NULL))
              OR (i.[EnvironmentID] <> d.[EnvironmentID] OR (i.[EnvironmentID] IS NULL AND d.[EnvironmentID] IS NOT NULL) OR (i.[EnvironmentID] IS NOT NULL AND d.[EnvironmentID] IS NULL))
              OR (i.[DataContextID] <> d.[DataContextID] OR (i.[DataContextID] IS NULL AND d.[DataContextID] IS NOT NULL) OR (i.[DataContextID] IS NOT NULL AND d.[DataContextID] IS NULL))
              OR (i.[ApplicationScope] <> d.[ApplicationScope] OR (i.[ApplicationScope] IS NULL AND d.[ApplicationScope] IS NOT NULL) OR (i.[ApplicationScope] IS NOT NULL AND d.[ApplicationScope] IS NULL))
              OR (i.[ApplicationID] <> d.[ApplicationID] OR (i.[ApplicationID] IS NULL AND d.[ApplicationID] IS NOT NULL) OR (i.[ApplicationID] IS NOT NULL AND d.[ApplicationID] IS NULL))
              OR (i.[DefaultAgentID] <> d.[DefaultAgentID] OR (i.[DefaultAgentID] IS NULL AND d.[DefaultAgentID] IS NOT NULL) OR (i.[DefaultAgentID] IS NOT NULL AND d.[DefaultAgentID] IS NULL))
              OR (i.[AdditionalData] <> d.[AdditionalData] OR (i.[AdditionalData] IS NULL AND d.[AdditionalData] IS NOT NULL) OR (i.[AdditionalData] IS NOT NULL AND d.[AdditionalData] IS NULL))
              OR (i.[RecordingFileID] <> d.[RecordingFileID] OR (i.[RecordingFileID] IS NULL AND d.[RecordingFileID] IS NOT NULL) OR (i.[RecordingFileID] IS NOT NULL AND d.[RecordingFileID] IS NULL))
              OR (i.[EgressID] <> d.[EgressID] OR (i.[EgressID] IS NULL AND d.[EgressID] IS NOT NULL) OR (i.[EgressID] IS NOT NULL AND d.[EgressID] IS NULL))
              OR (i.[VisitorKey] <> d.[VisitorKey] OR (i.[VisitorKey] IS NULL AND d.[VisitorKey] IS NOT NULL) OR (i.[VisitorKey] IS NOT NULL AND d.[VisitorKey] IS NULL))
              OR (i.[LastConversationID] <> d.[LastConversationID] OR (i.[LastConversationID] IS NULL AND d.[LastConversationID] IS NOT NULL) OR (i.[LastConversationID] IS NOT NULL AND d.[LastConversationID] IS NULL))
              OR (i.[AnchorKey] <> d.[AnchorKey] OR (i.[AnchorKey] IS NULL AND d.[AnchorKey] IS NOT NULL) OR (i.[AnchorKey] IS NOT NULL AND d.[AnchorKey] IS NULL))
              OR (i.[AnchorMetadata] <> d.[AnchorMetadata] OR (i.[AnchorMetadata] IS NULL AND d.[AnchorMetadata] IS NOT NULL) OR (i.[AnchorMetadata] IS NOT NULL AND d.[AnchorMetadata] IS NULL))
              OR (i.[TestRunID] <> d.[TestRunID] OR (i.[TestRunID] IS NULL AND d.[TestRunID] IS NOT NULL) OR (i.[TestRunID] IS NOT NULL AND d.[TestRunID] IS NULL))
          )
    )
    BEGIN
        THROW 51002, N'Non-owner updates on field-anchored conversations may only modify resolution or status fields.', 1;
    END
END
GO

-- 2. ConversationDetail: immutable ID, ConversationID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetail_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetail]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetail') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationDetail cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationID] <> d.[ConversationID] OR (i.[ConversationID] IS NULL AND d.[ConversationID] IS NOT NULL) OR (i.[ConversationID] IS NOT NULL AND d.[ConversationID] IS NULL))
           OR (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on ConversationDetail cannot be modified.', 1;
    END
END
GO

-- 3. ConversationBranch: immutable ID, ConversationID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationBranch_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationBranch]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationBranch') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationBranch cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationID] <> d.[ConversationID] OR (i.[ConversationID] IS NULL AND d.[ConversationID] IS NOT NULL) OR (i.[ConversationID] IS NOT NULL AND d.[ConversationID] IS NULL))
           OR (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on ConversationBranch cannot be modified.', 1;
    END
END
GO

-- 4. ConversationArtifact: immutable ID, ConversationID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationArtifact') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationArtifact cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationID] <> d.[ConversationID] OR (i.[ConversationID] IS NULL AND d.[ConversationID] IS NOT NULL) OR (i.[ConversationID] IS NOT NULL AND d.[ConversationID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationID on ConversationArtifact cannot be modified.', 1;
    END
END
GO

-- 5. ConversationDetailAttachment: immutable ID, ConversationDetailID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailAttachment_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailAttachment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationDetailID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailAttachment') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationDetailAttachment cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationDetailID] <> d.[ConversationDetailID] OR (i.[ConversationDetailID] IS NULL AND d.[ConversationDetailID] IS NOT NULL) OR (i.[ConversationDetailID] IS NOT NULL AND d.[ConversationDetailID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationDetailID on ConversationDetailAttachment cannot be modified.', 1;
    END
END
GO

-- 6. ConversationDetailArtifact: immutable ID, ConversationDetailID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationDetailID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailArtifact') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationDetailArtifact cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationDetailID] <> d.[ConversationDetailID] OR (i.[ConversationDetailID] IS NULL AND d.[ConversationDetailID] IS NOT NULL) OR (i.[ConversationDetailID] IS NOT NULL AND d.[ConversationDetailID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationDetailID on ConversationDetailArtifact cannot be modified.', 1;
    END
END
GO

-- 7. ConversationDetailRating: immutable ID, ConversationDetailID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailRating_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailRating]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([ConversationDetailID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailRating') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on ConversationDetailRating cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationDetailID] <> d.[ConversationDetailID] OR (i.[ConversationDetailID] IS NULL AND d.[ConversationDetailID] IS NOT NULL) OR (i.[ConversationDetailID] IS NOT NULL AND d.[ConversationDetailID] IS NULL))
           OR (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on ConversationDetailRating cannot be modified.', 1;
    END
END
GO

-- 8. AIAgentRun: immutable ID and UserID; ConversationID permits caller-owned initial bind (NULL -> own active X)
--    and caller-owned parent-delete detach (own X -> NULL) while rejecting reassignment to a different non-null conversation (F1/B1/N2).
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIAgentRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([UserID]) OR UPDATE([ConversationID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AIAgentRun') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on AIAgentRun cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (d.[ConversationID] IS NOT NULL AND i.[ConversationID] IS NOT NULL AND i.[ConversationID] <> d.[ConversationID])
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on AIAgentRun cannot be modified.', 1;
    END

    DECLARE @callerUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));

    -- F1 (N2): Detaching ConversationID (X -> NULL) requires the caller to own the previously bound Conversation.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[ConversationID] IS NOT NULL
          AND i.[ConversationID] IS NULL
          AND NOT EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Conversation] c
              WHERE c.[ID] = d.[ConversationID]
                AND LOWER(CONVERT(NVARCHAR(36), c.[UserID])) = @callerUserId
          )
    )
    BEGIN
        THROW 51002, N'ConversationID on AIAgentRun may only be detached by the owner of the bound Conversation.', 1;
    END

    -- F1 (B1): Binding a previously NULL ConversationID requires an active Conversation owned by the current user.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[ConversationID] IS NULL
          AND i.[ConversationID] IS NOT NULL
          AND NOT EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Conversation] c
              WHERE c.[ID] = i.[ConversationID]
                AND LOWER(CONVERT(NVARCHAR(36), c.[UserID])) = @callerUserId
                AND c.[__mj_DeletedAt] IS NULL
          )
    )
    BEGIN
        THROW 51002, N'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user.', 1;
    END
END
GO

-- 9. AIAgentRunStep: immutable ID, AgentRunID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRunStep_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIAgentRunStep]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([AgentRunID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AIAgentRunStep') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on AIAgentRunStep cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[AgentRunID] <> d.[AgentRunID] OR (i.[AgentRunID] IS NULL AND d.[AgentRunID] IS NOT NULL) OR (i.[AgentRunID] IS NOT NULL AND d.[AgentRunID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column AgentRunID on AIAgentRunStep cannot be modified.', 1;
    END
END
GO

-- 10. AIPromptRun: immutable ID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIPromptRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIPromptRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AIPromptRun') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on AIPromptRun cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership column UserID on AIPromptRun cannot be modified.', 1;
    END
END
GO

-- 11. AgentChannelParticipant: immutable ID, AgentChannelID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([AgentChannelID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AgentChannelParticipant') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on AgentChannelParticipant cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[AgentChannelID] <> d.[AgentChannelID] OR (i.[AgentChannelID] IS NULL AND d.[AgentChannelID] IS NOT NULL) OR (i.[AgentChannelID] IS NOT NULL AND d.[AgentChannelID] IS NULL))
           OR (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on AgentChannelParticipant cannot be modified.', 1;
    END
END
GO

-- 12. Transcript: immutable ID, OwnerUserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ImmutableOwnership]
ON [${flyway:defaultSchema}].[Transcript]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([OwnerUserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'Transcript') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on Transcript cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[OwnerUserID] <> d.[OwnerUserID] OR (i.[OwnerUserID] IS NULL AND d.[OwnerUserID] IS NOT NULL) OR (i.[OwnerUserID] IS NOT NULL AND d.[OwnerUserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership column OwnerUserID on Transcript cannot be modified.', 1;
    END
END
GO

-- 13. TranscriptionRun: immutable ID, TranscriptID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscriptionRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[TranscriptionRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([TranscriptID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'TranscriptionRun') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on TranscriptionRun cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[TranscriptID] <> d.[TranscriptID] OR (i.[TranscriptID] IS NULL AND d.[TranscriptID] IS NOT NULL) OR (i.[TranscriptID] IS NOT NULL AND d.[TranscriptID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column TranscriptID on TranscriptionRun cannot be modified.', 1;
    END
END
GO

-- 14. TranscriptSegment: immutable ID, TranscriptID, TranscriptionRunID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscriptSegment_ImmutableOwnership]
ON [${flyway:defaultSchema}].[TranscriptSegment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([TranscriptID]) OR UPDATE([TranscriptionRunID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'TranscriptSegment') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on TranscriptSegment cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[TranscriptID] <> d.[TranscriptID] OR (i.[TranscriptID] IS NULL AND d.[TranscriptID] IS NOT NULL) OR (i.[TranscriptID] IS NOT NULL AND d.[TranscriptID] IS NULL))
           OR (i.[TranscriptionRunID] <> d.[TranscriptionRunID] OR (i.[TranscriptionRunID] IS NULL AND d.[TranscriptionRunID] IS NOT NULL) OR (i.[TranscriptionRunID] IS NOT NULL AND d.[TranscriptionRunID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent columns on TranscriptSegment cannot be modified.', 1;
    END
END
GO

-- 15. NotetakerSession: immutable ID and OwnerUserID; TranscriptID permits caller-owned initial bind (NULL -> own X)
--     and caller-owned parent-delete detach (own X -> NULL) while rejecting reassignment to a different non-null transcript (F1/B1/N2).
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSession_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerSession]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([OwnerUserID]) OR UPDATE([TranscriptID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'NotetakerSession') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on NotetakerSession cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[OwnerUserID] <> d.[OwnerUserID] OR (i.[OwnerUserID] IS NULL AND d.[OwnerUserID] IS NOT NULL) OR (i.[OwnerUserID] IS NOT NULL AND d.[OwnerUserID] IS NULL))
           OR (d.[TranscriptID] IS NOT NULL AND i.[TranscriptID] IS NOT NULL AND i.[TranscriptID] <> d.[TranscriptID])
    )
    BEGIN
        THROW 51002, N'Immutable ownership or transcript binding on NotetakerSession cannot be modified.', 1;
    END

    DECLARE @callerUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));

    -- F1 (N2): Detaching TranscriptID (X -> NULL) requires the caller to own the previously bound Transcript.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[TranscriptID] IS NOT NULL
          AND i.[TranscriptID] IS NULL
          AND NOT EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Transcript] t
              WHERE t.[ID] = d.[TranscriptID]
                AND LOWER(CONVERT(NVARCHAR(36), t.[OwnerUserID])) = @callerUserId
          )
    )
    BEGIN
        THROW 51002, N'TranscriptID on NotetakerSession may only be detached by the owner of the bound Transcript.', 1;
    END

    -- F1 (B1): Binding a previously NULL TranscriptID requires a Transcript owned by the current user.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[TranscriptID] IS NULL
          AND i.[TranscriptID] IS NOT NULL
          AND NOT EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Transcript] t
              WHERE t.[ID] = i.[TranscriptID]
                AND LOWER(CONVERT(NVARCHAR(36), t.[OwnerUserID])) = @callerUserId
          )
    )
    BEGIN
        THROW 51002, N'TranscriptID on NotetakerSession may only be bound to a Transcript owned by the current user.', 1;
    END
END
GO

-- 16. NotetakerSessionParticipant: immutable ID, NotetakerSessionID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSessionParticipant_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerSessionParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([NotetakerSessionID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'NotetakerSessionParticipant') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on NotetakerSessionParticipant cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[NotetakerSessionID] <> d.[NotetakerSessionID] OR (i.[NotetakerSessionID] IS NULL AND d.[NotetakerSessionID] IS NOT NULL) OR (i.[NotetakerSessionID] IS NOT NULL AND d.[NotetakerSessionID] IS NULL))
           OR (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on NotetakerSessionParticipant cannot be modified.', 1;
    END
END
GO

-- 17. NotetakerRecordingShard: immutable ID, NotetakerSessionID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerRecordingShard_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerRecordingShard]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([NotetakerSessionID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'NotetakerRecordingShard') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on NotetakerRecordingShard cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[NotetakerSessionID] <> d.[NotetakerSessionID] OR (i.[NotetakerSessionID] IS NULL AND d.[NotetakerSessionID] IS NOT NULL) OR (i.[NotetakerSessionID] IS NOT NULL AND d.[NotetakerSessionID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column NotetakerSessionID on NotetakerRecordingShard cannot be modified.', 1;
    END
END
GO

-- 18. NotetakerNote: immutable ID, NotetakerSessionID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerNote_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerNote]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ID]) OR UPDATE([NotetakerSessionID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'NotetakerNote') = 0 RETURN;

    IF UPDATE([ID])
    BEGIN
        THROW 51002, N'Primary key column ID on NotetakerNote cannot be modified.', 1;
    END

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[NotetakerSessionID] <> d.[NotetakerSessionID] OR (i.[NotetakerSessionID] IS NULL AND d.[NotetakerSessionID] IS NOT NULL) OR (i.[NotetakerSessionID] IS NOT NULL AND d.[NotetakerSessionID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column NotetakerSessionID on NotetakerNote cannot be modified.', 1;
    END
END
GO



















































-- =============================================================================
-- =============================================================================
-- GENERATED CODEGEN OUTPUT BELOW — DO NOT EDIT BY HAND
--
-- Produced by MemberJunction CodeGen for MJ: Conversations soft-delete
-- (__mj_DeletedAt EntityField insert, vwConversations with WHERE __mj_DeletedAt
-- IS NULL, spCreateConversation, spUpdateConversation, spDeleteConversation
-- soft-delete UPDATE, and procedure/view permission grants).
-- Unrelated fresh-install EntityIndex / other-entity regenerations were
-- excluded. If the hand DDL above changes, re-run CodeGen and replace this
-- entire generated section.
-- =============================================================================
-- =============================================================================

/* SQL text to insert 1 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '81a5fa9c-2305-4dfa-bd47-e8b3c4970368' OR (EntityID = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = '__mj_DeletedAt')) BEGIN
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
            '81a5fa9c-2305-4dfa-bd47-e8b3c4970368',
            '13248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Conversations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'),
            '__mj_DeletedAt',
            'Deleted At',
            'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows are hidden from vwConversations while the conversation shell is retained for observability.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            0,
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
GO

/* Base View SQL for MJ: Conversations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: vwConversations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Conversations
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Conversation
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwConversations]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwConversations];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwConversations]
AS
SELECT
    c.*,
    MJUser_UserID.[Name] AS [User],
    MJEntity_LinkedEntityID.[Name] AS [LinkedEntity],
    MJDataContext_DataContextID.[Name] AS [DataContext],
    MJEnvironment_EnvironmentID.[Name] AS [Environment],
    MJProject_ProjectID.[Name] AS [Project],
    MJTestRun_TestRunID.[Test] AS [TestRun],
    MJApplication_ApplicationID.[Name] AS [Application],
    MJAIAgent_DefaultAgentID.[Name] AS [DefaultAgent],
    MJFile_RecordingFileID.[Name] AS [RecordingFile],
    MJConversation_LastConversationID.[Name] AS [LastConversation],
    MJUser_ResolvedByUserID.[Name] AS [ResolvedByUser],
    MJConversationType_TypeID.[Name] AS [Type],
    MJConversation_ParentID.[Name] AS [Parent],
    hier_ParentID.RootID AS [RootParentID],
    hier_ParentID.Depth AS [ParentIDDepth],
    hier_ParentID.Path AS [ParentIDPath],
    hier_ParentID.IsLeaf AS [ParentIDIsLeaf],
    hier_ParentID.ChildCount AS [ParentIDChildCount]
FROM
    [${flyway:defaultSchema}].[Conversation] AS c
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [c].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_LinkedEntityID
  ON
    [c].[LinkedEntityID] = MJEntity_LinkedEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[DataContext] AS MJDataContext_DataContextID
  ON
    [c].[DataContextID] = MJDataContext_DataContextID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Environment] AS MJEnvironment_EnvironmentID
  ON
    [c].[EnvironmentID] = MJEnvironment_EnvironmentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Project] AS MJProject_ProjectID
  ON
    [c].[ProjectID] = MJProject_ProjectID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwTestRuns] AS MJTestRun_TestRunID
  ON
    [c].[TestRunID] = MJTestRun_TestRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Application] AS MJApplication_ApplicationID
  ON
    [c].[ApplicationID] = MJApplication_ApplicationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_DefaultAgentID
  ON
    [c].[DefaultAgentID] = MJAIAgent_DefaultAgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_RecordingFileID
  ON
    [c].[RecordingFileID] = MJFile_RecordingFileID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_LastConversationID
  ON
    [c].[LastConversationID] = MJConversation_LastConversationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_ResolvedByUserID
  ON
    [c].[ResolvedByUserID] = MJUser_ResolvedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ConversationType] AS MJConversationType_TypeID
  ON
    [c].[TypeID] = MJConversationType_TypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_ParentID
  ON
    [c].[ParentID] = MJConversation_ParentID.[ID]
OUTER APPLY
    [${flyway:defaultSchema}].[fnConversationParentID_GetHierarchyMeta]([c].[ID], [c].[ParentID]) AS hier_ParentID
WHERE
    c.[__mj_DeletedAt] IS NULL
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_UI]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Integration]
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversations] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* Base View Permissions SQL for MJ: Conversations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: Permissions for vwConversations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_UI]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Integration]
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversations] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spCreate SQL for MJ: Conversations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: spCreateConversation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Conversation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateConversation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateConversation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateConversation]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @ExternalID_Clear bit = 0,
    @ExternalID nvarchar(500) = NULL,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IsArchived bit = NULL,
    @LinkedEntityID_Clear bit = 0,
    @LinkedEntityID uniqueidentifier = NULL,
    @LinkedRecordID_Clear bit = 0,
    @LinkedRecordID nvarchar(500) = NULL,
    @DataContextID_Clear bit = 0,
    @DataContextID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @EnvironmentID uniqueidentifier = NULL,
    @ProjectID_Clear bit = 0,
    @ProjectID uniqueidentifier = NULL,
    @IsPinned bit = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @ApplicationScope nvarchar(20) = NULL,
    @ApplicationID_Clear bit = 0,
    @ApplicationID uniqueidentifier = NULL,
    @DefaultAgentID_Clear bit = 0,
    @DefaultAgentID uniqueidentifier = NULL,
    @AdditionalData_Clear bit = 0,
    @AdditionalData nvarchar(MAX) = NULL,
    @RecordingFileID_Clear bit = 0,
    @RecordingFileID uniqueidentifier = NULL,
    @EgressID_Clear bit = 0,
    @EgressID nvarchar(255) = NULL,
    @VisitorKey_Clear bit = 0,
    @VisitorKey nvarchar(255) = NULL,
    @LastConversationID_Clear bit = 0,
    @LastConversationID uniqueidentifier = NULL,
    @AnchorType_Clear bit = 0,
    @AnchorType nvarchar(30) = NULL,
    @AnchorKey_Clear bit = 0,
    @AnchorKey nvarchar(255) = NULL,
    @AnchorMetadata_Clear bit = 0,
    @AnchorMetadata nvarchar(MAX) = NULL,
    @IsResolved bit = NULL,
    @ResolvedByUserID_Clear bit = 0,
    @ResolvedByUserID uniqueidentifier = NULL,
    @ResolvedAt_Clear bit = 0,
    @ResolvedAt datetimeoffset = NULL,
    @TypeID uniqueidentifier = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Conversation]
            (
                [ID],
                [UserID],
                [ExternalID],
                [Name],
                [Description],
                [IsArchived],
                [LinkedEntityID],
                [LinkedRecordID],
                [DataContextID],
                [Status],
                [EnvironmentID],
                [ProjectID],
                [IsPinned],
                [TestRunID],
                [ApplicationScope],
                [ApplicationID],
                [DefaultAgentID],
                [AdditionalData],
                [RecordingFileID],
                [EgressID],
                [VisitorKey],
                [LastConversationID],
                [AnchorType],
                [AnchorKey],
                [AnchorMetadata],
                [IsResolved],
                [ResolvedByUserID],
                [ResolvedAt],
                [TypeID],
                [ParentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                CASE WHEN @ExternalID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalID, NULL) END,
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@IsArchived, 0),
                CASE WHEN @LinkedEntityID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedEntityID, NULL) END,
                CASE WHEN @LinkedRecordID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedRecordID, NULL) END,
                CASE WHEN @DataContextID_Clear = 1 THEN NULL ELSE ISNULL(@DataContextID, NULL) END,
                ISNULL(@Status, 'Available'),
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN @ProjectID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectID, NULL) END,
                ISNULL(@IsPinned, 0),
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                ISNULL(@ApplicationScope, 'Global'),
                CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, NULL) END,
                CASE WHEN @DefaultAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultAgentID, NULL) END,
                CASE WHEN @AdditionalData_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalData, NULL) END,
                CASE WHEN @RecordingFileID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingFileID, NULL) END,
                CASE WHEN @EgressID_Clear = 1 THEN NULL ELSE ISNULL(@EgressID, NULL) END,
                CASE WHEN @VisitorKey_Clear = 1 THEN NULL ELSE ISNULL(@VisitorKey, NULL) END,
                CASE WHEN @LastConversationID_Clear = 1 THEN NULL ELSE ISNULL(@LastConversationID, NULL) END,
                CASE WHEN @AnchorType_Clear = 1 THEN NULL ELSE ISNULL(@AnchorType, NULL) END,
                CASE WHEN @AnchorKey_Clear = 1 THEN NULL ELSE ISNULL(@AnchorKey, NULL) END,
                CASE WHEN @AnchorMetadata_Clear = 1 THEN NULL ELSE ISNULL(@AnchorMetadata, NULL) END,
                ISNULL(@IsResolved, 0),
                CASE WHEN @ResolvedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedByUserID, NULL) END,
                CASE WHEN @ResolvedAt_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedAt, NULL) END,
                CASE WHEN @TypeID = '00000000-0000-0000-0000-000000000000' THEN '7F81FF57-C5A8-464D-B3B4-35A4FCF10717' ELSE ISNULL(@TypeID, '7F81FF57-C5A8-464D-B3B4-35A4FCF10717') END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Conversation]
            (
                [UserID],
                [ExternalID],
                [Name],
                [Description],
                [IsArchived],
                [LinkedEntityID],
                [LinkedRecordID],
                [DataContextID],
                [Status],
                [EnvironmentID],
                [ProjectID],
                [IsPinned],
                [TestRunID],
                [ApplicationScope],
                [ApplicationID],
                [DefaultAgentID],
                [AdditionalData],
                [RecordingFileID],
                [EgressID],
                [VisitorKey],
                [LastConversationID],
                [AnchorType],
                [AnchorKey],
                [AnchorMetadata],
                [IsResolved],
                [ResolvedByUserID],
                [ResolvedAt],
                [TypeID],
                [ParentID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                CASE WHEN @ExternalID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalID, NULL) END,
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@IsArchived, 0),
                CASE WHEN @LinkedEntityID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedEntityID, NULL) END,
                CASE WHEN @LinkedRecordID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedRecordID, NULL) END,
                CASE WHEN @DataContextID_Clear = 1 THEN NULL ELSE ISNULL(@DataContextID, NULL) END,
                ISNULL(@Status, 'Available'),
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN @ProjectID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectID, NULL) END,
                ISNULL(@IsPinned, 0),
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                ISNULL(@ApplicationScope, 'Global'),
                CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, NULL) END,
                CASE WHEN @DefaultAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultAgentID, NULL) END,
                CASE WHEN @AdditionalData_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalData, NULL) END,
                CASE WHEN @RecordingFileID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingFileID, NULL) END,
                CASE WHEN @EgressID_Clear = 1 THEN NULL ELSE ISNULL(@EgressID, NULL) END,
                CASE WHEN @VisitorKey_Clear = 1 THEN NULL ELSE ISNULL(@VisitorKey, NULL) END,
                CASE WHEN @LastConversationID_Clear = 1 THEN NULL ELSE ISNULL(@LastConversationID, NULL) END,
                CASE WHEN @AnchorType_Clear = 1 THEN NULL ELSE ISNULL(@AnchorType, NULL) END,
                CASE WHEN @AnchorKey_Clear = 1 THEN NULL ELSE ISNULL(@AnchorKey, NULL) END,
                CASE WHEN @AnchorMetadata_Clear = 1 THEN NULL ELSE ISNULL(@AnchorMetadata, NULL) END,
                ISNULL(@IsResolved, 0),
                CASE WHEN @ResolvedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedByUserID, NULL) END,
                CASE WHEN @ResolvedAt_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedAt, NULL) END,
                CASE WHEN @TypeID = '00000000-0000-0000-0000-000000000000' THEN '7F81FF57-C5A8-464D-B3B4-35A4FCF10717' ELSE ISNULL(@TypeID, '7F81FF57-C5A8-464D-B3B4-35A4FCF10717') END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwConversations] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] TO [cdp_UI];

/* spCreate Permissions for MJ: Conversations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] TO [cdp_UI];

/* spUpdate SQL for MJ: Conversations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: spUpdateConversation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Conversation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateConversation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateConversation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateConversation]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @ExternalID_Clear bit = 0,
    @ExternalID nvarchar(500) = NULL,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @IsArchived bit = NULL,
    @LinkedEntityID_Clear bit = 0,
    @LinkedEntityID uniqueidentifier = NULL,
    @LinkedRecordID_Clear bit = 0,
    @LinkedRecordID nvarchar(500) = NULL,
    @DataContextID_Clear bit = 0,
    @DataContextID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @EnvironmentID uniqueidentifier = NULL,
    @ProjectID_Clear bit = 0,
    @ProjectID uniqueidentifier = NULL,
    @IsPinned bit = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @ApplicationScope nvarchar(20) = NULL,
    @ApplicationID_Clear bit = 0,
    @ApplicationID uniqueidentifier = NULL,
    @DefaultAgentID_Clear bit = 0,
    @DefaultAgentID uniqueidentifier = NULL,
    @AdditionalData_Clear bit = 0,
    @AdditionalData nvarchar(MAX) = NULL,
    @RecordingFileID_Clear bit = 0,
    @RecordingFileID uniqueidentifier = NULL,
    @EgressID_Clear bit = 0,
    @EgressID nvarchar(255) = NULL,
    @VisitorKey_Clear bit = 0,
    @VisitorKey nvarchar(255) = NULL,
    @LastConversationID_Clear bit = 0,
    @LastConversationID uniqueidentifier = NULL,
    @AnchorType_Clear bit = 0,
    @AnchorType nvarchar(30) = NULL,
    @AnchorKey_Clear bit = 0,
    @AnchorKey nvarchar(255) = NULL,
    @AnchorMetadata_Clear bit = 0,
    @AnchorMetadata nvarchar(MAX) = NULL,
    @IsResolved bit = NULL,
    @ResolvedByUserID_Clear bit = 0,
    @ResolvedByUserID uniqueidentifier = NULL,
    @ResolvedAt_Clear bit = 0,
    @ResolvedAt datetimeoffset = NULL,
    @TypeID uniqueidentifier = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Conversation]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [ExternalID] = CASE WHEN @ExternalID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalID, [ExternalID]) END,
        [Name] = CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, [Name]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [IsArchived] = ISNULL(@IsArchived, [IsArchived]),
        [LinkedEntityID] = CASE WHEN @LinkedEntityID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedEntityID, [LinkedEntityID]) END,
        [LinkedRecordID] = CASE WHEN @LinkedRecordID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedRecordID, [LinkedRecordID]) END,
        [DataContextID] = CASE WHEN @DataContextID_Clear = 1 THEN NULL ELSE ISNULL(@DataContextID, [DataContextID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [EnvironmentID] = ISNULL(@EnvironmentID, [EnvironmentID]),
        [ProjectID] = CASE WHEN @ProjectID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectID, [ProjectID]) END,
        [IsPinned] = ISNULL(@IsPinned, [IsPinned]),
        [TestRunID] = CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, [TestRunID]) END,
        [ApplicationScope] = ISNULL(@ApplicationScope, [ApplicationScope]),
        [ApplicationID] = CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, [ApplicationID]) END,
        [DefaultAgentID] = CASE WHEN @DefaultAgentID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultAgentID, [DefaultAgentID]) END,
        [AdditionalData] = CASE WHEN @AdditionalData_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalData, [AdditionalData]) END,
        [RecordingFileID] = CASE WHEN @RecordingFileID_Clear = 1 THEN NULL ELSE ISNULL(@RecordingFileID, [RecordingFileID]) END,
        [EgressID] = CASE WHEN @EgressID_Clear = 1 THEN NULL ELSE ISNULL(@EgressID, [EgressID]) END,
        [VisitorKey] = CASE WHEN @VisitorKey_Clear = 1 THEN NULL ELSE ISNULL(@VisitorKey, [VisitorKey]) END,
        [LastConversationID] = CASE WHEN @LastConversationID_Clear = 1 THEN NULL ELSE ISNULL(@LastConversationID, [LastConversationID]) END,
        [AnchorType] = CASE WHEN @AnchorType_Clear = 1 THEN NULL ELSE ISNULL(@AnchorType, [AnchorType]) END,
        [AnchorKey] = CASE WHEN @AnchorKey_Clear = 1 THEN NULL ELSE ISNULL(@AnchorKey, [AnchorKey]) END,
        [AnchorMetadata] = CASE WHEN @AnchorMetadata_Clear = 1 THEN NULL ELSE ISNULL(@AnchorMetadata, [AnchorMetadata]) END,
        [IsResolved] = ISNULL(@IsResolved, [IsResolved]),
        [ResolvedByUserID] = CASE WHEN @ResolvedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedByUserID, [ResolvedByUserID]) END,
        [ResolvedAt] = CASE WHEN @ResolvedAt_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedAt, [ResolvedAt]) END,
        [TypeID] = ISNULL(@TypeID, [TypeID]),
        [ParentID] = CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, [ParentID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwConversations] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwConversations]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Conversation table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateConversation]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateConversation];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateConversation
ON [${flyway:defaultSchema}].[Conversation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Conversation]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Conversation] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Conversations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] TO [cdp_UI];

/* spDelete SQL for MJ: Conversations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: spDeleteConversation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Conversation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteConversation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteConversation];
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteConversation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @StartedTran BIT = 0;
    IF @@TRANCOUNT = 0
    BEGIN
        BEGIN TRANSACTION;
        SET @StartedTran = 1;
    END
    BEGIN TRY
    -- Cascade update on AIAgentExample using cursor to call spUpdateAIAgentExample
    DECLARE @MJAIAgentExamples_SourceConversationIDID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_UserID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_Type nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceConversationID_ExampleInput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationID_ExampleOutput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationID_IsAutoGenerated bit
    DECLARE @MJAIAgentExamples_SourceConversationID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_SuccessScore decimal(5, 2)
    DECLARE @MJAIAgentExamples_SourceConversationID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationID_Status nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceConversationID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceConversationID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentExamples_SourceConversationID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceConversationID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceConversationID_AccessCount int
    DECLARE @MJAIAgentExamples_SourceConversationID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceConversationID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE cascade_update_MJAIAgentExamples_SourceConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [AgentID], [UserID], [CompanyID], [Type], [ExampleInput], [ExampleOutput], [IsAutoGenerated], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [SuccessScore], [Comments], [Status], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [EmbeddingVectorBinary]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [SourceConversationID] = @ID

    OPEN cascade_update_MJAIAgentExamples_SourceConversationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceConversationID_cursor INTO @MJAIAgentExamples_SourceConversationIDID, @MJAIAgentExamples_SourceConversationID_AgentID, @MJAIAgentExamples_SourceConversationID_UserID, @MJAIAgentExamples_SourceConversationID_CompanyID, @MJAIAgentExamples_SourceConversationID_Type, @MJAIAgentExamples_SourceConversationID_ExampleInput, @MJAIAgentExamples_SourceConversationID_ExampleOutput, @MJAIAgentExamples_SourceConversationID_IsAutoGenerated, @MJAIAgentExamples_SourceConversationID_SourceConversationID, @MJAIAgentExamples_SourceConversationID_SourceConversationDetailID, @MJAIAgentExamples_SourceConversationID_SourceAIAgentRunID, @MJAIAgentExamples_SourceConversationID_SuccessScore, @MJAIAgentExamples_SourceConversationID_Comments, @MJAIAgentExamples_SourceConversationID_Status, @MJAIAgentExamples_SourceConversationID_EmbeddingVector, @MJAIAgentExamples_SourceConversationID_EmbeddingModelID, @MJAIAgentExamples_SourceConversationID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceConversationID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceConversationID_SecondaryScopes, @MJAIAgentExamples_SourceConversationID_LastAccessedAt, @MJAIAgentExamples_SourceConversationID_AccessCount, @MJAIAgentExamples_SourceConversationID_ExpiresAt, @MJAIAgentExamples_SourceConversationID_EmbeddingVectorBinary

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentExamples_SourceConversationID_SourceConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentExample] @ID = @MJAIAgentExamples_SourceConversationIDID, @AgentID = @MJAIAgentExamples_SourceConversationID_AgentID, @UserID = @MJAIAgentExamples_SourceConversationID_UserID, @CompanyID = @MJAIAgentExamples_SourceConversationID_CompanyID, @Type = @MJAIAgentExamples_SourceConversationID_Type, @ExampleInput = @MJAIAgentExamples_SourceConversationID_ExampleInput, @ExampleOutput = @MJAIAgentExamples_SourceConversationID_ExampleOutput, @IsAutoGenerated = @MJAIAgentExamples_SourceConversationID_IsAutoGenerated, @SourceConversationID_Clear = 1, @SourceConversationID = @MJAIAgentExamples_SourceConversationID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentExamples_SourceConversationID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentExamples_SourceConversationID_SourceAIAgentRunID, @SuccessScore = @MJAIAgentExamples_SourceConversationID_SuccessScore, @Comments = @MJAIAgentExamples_SourceConversationID_Comments, @Status = @MJAIAgentExamples_SourceConversationID_Status, @EmbeddingVector = @MJAIAgentExamples_SourceConversationID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentExamples_SourceConversationID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentExamples_SourceConversationID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentExamples_SourceConversationID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentExamples_SourceConversationID_SecondaryScopes, @LastAccessedAt = @MJAIAgentExamples_SourceConversationID_LastAccessedAt, @AccessCount = @MJAIAgentExamples_SourceConversationID_AccessCount, @ExpiresAt = @MJAIAgentExamples_SourceConversationID_ExpiresAt, @EmbeddingVectorBinary = @MJAIAgentExamples_SourceConversationID_EmbeddingVectorBinary

        FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceConversationID_cursor INTO @MJAIAgentExamples_SourceConversationIDID, @MJAIAgentExamples_SourceConversationID_AgentID, @MJAIAgentExamples_SourceConversationID_UserID, @MJAIAgentExamples_SourceConversationID_CompanyID, @MJAIAgentExamples_SourceConversationID_Type, @MJAIAgentExamples_SourceConversationID_ExampleInput, @MJAIAgentExamples_SourceConversationID_ExampleOutput, @MJAIAgentExamples_SourceConversationID_IsAutoGenerated, @MJAIAgentExamples_SourceConversationID_SourceConversationID, @MJAIAgentExamples_SourceConversationID_SourceConversationDetailID, @MJAIAgentExamples_SourceConversationID_SourceAIAgentRunID, @MJAIAgentExamples_SourceConversationID_SuccessScore, @MJAIAgentExamples_SourceConversationID_Comments, @MJAIAgentExamples_SourceConversationID_Status, @MJAIAgentExamples_SourceConversationID_EmbeddingVector, @MJAIAgentExamples_SourceConversationID_EmbeddingModelID, @MJAIAgentExamples_SourceConversationID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceConversationID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceConversationID_SecondaryScopes, @MJAIAgentExamples_SourceConversationID_LastAccessedAt, @MJAIAgentExamples_SourceConversationID_AccessCount, @MJAIAgentExamples_SourceConversationID_ExpiresAt, @MJAIAgentExamples_SourceConversationID_EmbeddingVectorBinary
    END

    CLOSE cascade_update_MJAIAgentExamples_SourceConversationID_cursor
    DEALLOCATE cascade_update_MJAIAgentExamples_SourceConversationID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_SourceConversationIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_SourceConversationID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_SourceConversationID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationID_AccessCount int
    DECLARE @MJAIAgentNotes_SourceConversationID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_SourceConversationID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_SourceConversationID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceConversationID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_SourceConversationID_IsCanonical bit
    DECLARE @MJAIAgentNotes_SourceConversationID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceConversationID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceConversationID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_SourceConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [SourceConversationID] = @ID

    OPEN cascade_update_MJAIAgentNotes_SourceConversationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceConversationID_cursor INTO @MJAIAgentNotes_SourceConversationIDID, @MJAIAgentNotes_SourceConversationID_AgentID, @MJAIAgentNotes_SourceConversationID_AgentNoteTypeID, @MJAIAgentNotes_SourceConversationID_Note, @MJAIAgentNotes_SourceConversationID_UserID, @MJAIAgentNotes_SourceConversationID_Type, @MJAIAgentNotes_SourceConversationID_IsAutoGenerated, @MJAIAgentNotes_SourceConversationID_Comments, @MJAIAgentNotes_SourceConversationID_Status, @MJAIAgentNotes_SourceConversationID_SourceConversationID, @MJAIAgentNotes_SourceConversationID_SourceConversationDetailID, @MJAIAgentNotes_SourceConversationID_SourceAIAgentRunID, @MJAIAgentNotes_SourceConversationID_CompanyID, @MJAIAgentNotes_SourceConversationID_EmbeddingVector, @MJAIAgentNotes_SourceConversationID_EmbeddingModelID, @MJAIAgentNotes_SourceConversationID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceConversationID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceConversationID_SecondaryScopes, @MJAIAgentNotes_SourceConversationID_LastAccessedAt, @MJAIAgentNotes_SourceConversationID_AccessCount, @MJAIAgentNotes_SourceConversationID_ExpiresAt, @MJAIAgentNotes_SourceConversationID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceConversationID_ConsolidationCount, @MJAIAgentNotes_SourceConversationID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceConversationID_ProtectionTier, @MJAIAgentNotes_SourceConversationID_ImportanceScore, @MJAIAgentNotes_SourceConversationID_AuthorType, @MJAIAgentNotes_SourceConversationID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceConversationID_IsCanonical, @MJAIAgentNotes_SourceConversationID_CanonApprovedByUserID, @MJAIAgentNotes_SourceConversationID_CanonApprovedAt, @MJAIAgentNotes_SourceConversationID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_SourceConversationID_SourceConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_SourceConversationIDID, @AgentID = @MJAIAgentNotes_SourceConversationID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_SourceConversationID_AgentNoteTypeID, @Note = @MJAIAgentNotes_SourceConversationID_Note, @UserID = @MJAIAgentNotes_SourceConversationID_UserID, @Type = @MJAIAgentNotes_SourceConversationID_Type, @IsAutoGenerated = @MJAIAgentNotes_SourceConversationID_IsAutoGenerated, @Comments = @MJAIAgentNotes_SourceConversationID_Comments, @Status = @MJAIAgentNotes_SourceConversationID_Status, @SourceConversationID_Clear = 1, @SourceConversationID = @MJAIAgentNotes_SourceConversationID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentNotes_SourceConversationID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentNotes_SourceConversationID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_SourceConversationID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_SourceConversationID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_SourceConversationID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_SourceConversationID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_SourceConversationID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_SourceConversationID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_SourceConversationID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_SourceConversationID_AccessCount, @ExpiresAt = @MJAIAgentNotes_SourceConversationID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_SourceConversationID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_SourceConversationID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_SourceConversationID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_SourceConversationID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_SourceConversationID_ImportanceScore, @AuthorType = @MJAIAgentNotes_SourceConversationID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_SourceConversationID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_SourceConversationID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_SourceConversationID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_SourceConversationID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_SourceConversationID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceConversationID_cursor INTO @MJAIAgentNotes_SourceConversationIDID, @MJAIAgentNotes_SourceConversationID_AgentID, @MJAIAgentNotes_SourceConversationID_AgentNoteTypeID, @MJAIAgentNotes_SourceConversationID_Note, @MJAIAgentNotes_SourceConversationID_UserID, @MJAIAgentNotes_SourceConversationID_Type, @MJAIAgentNotes_SourceConversationID_IsAutoGenerated, @MJAIAgentNotes_SourceConversationID_Comments, @MJAIAgentNotes_SourceConversationID_Status, @MJAIAgentNotes_SourceConversationID_SourceConversationID, @MJAIAgentNotes_SourceConversationID_SourceConversationDetailID, @MJAIAgentNotes_SourceConversationID_SourceAIAgentRunID, @MJAIAgentNotes_SourceConversationID_CompanyID, @MJAIAgentNotes_SourceConversationID_EmbeddingVector, @MJAIAgentNotes_SourceConversationID_EmbeddingModelID, @MJAIAgentNotes_SourceConversationID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceConversationID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceConversationID_SecondaryScopes, @MJAIAgentNotes_SourceConversationID_LastAccessedAt, @MJAIAgentNotes_SourceConversationID_AccessCount, @MJAIAgentNotes_SourceConversationID_ExpiresAt, @MJAIAgentNotes_SourceConversationID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceConversationID_ConsolidationCount, @MJAIAgentNotes_SourceConversationID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceConversationID_ProtectionTier, @MJAIAgentNotes_SourceConversationID_ImportanceScore, @MJAIAgentNotes_SourceConversationID_AuthorType, @MJAIAgentNotes_SourceConversationID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceConversationID_IsCanonical, @MJAIAgentNotes_SourceConversationID_CanonApprovedByUserID, @MJAIAgentNotes_SourceConversationID_CanonApprovedAt, @MJAIAgentNotes_SourceConversationID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_SourceConversationID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_SourceConversationID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_ConversationIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_ConversationID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationID_Success bit
    DECLARE @MJAIAgentRuns_ConversationID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConversationID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConversationID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConversationID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_ConversationID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_ConversationID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_ConversationID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_ConversationID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_Verbose bit
    DECLARE @MJAIAgentRuns_ConversationID_EffortLevel int
    DECLARE @MJAIAgentRuns_ConversationID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_ConversationID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_ConversationID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConversationID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_ConversationID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_ConversationID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConversationID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConversationID_PlanMode bit
    DECLARE @MJAIAgentRuns_ConversationID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_ConversationID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_ConversationID_BoundActionParams nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentRuns_ConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ConversationID] = @ID

    OPEN cascade_update_MJAIAgentRuns_ConversationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConversationID_cursor INTO @MJAIAgentRuns_ConversationIDID, @MJAIAgentRuns_ConversationID_AgentID, @MJAIAgentRuns_ConversationID_ParentRunID, @MJAIAgentRuns_ConversationID_Status, @MJAIAgentRuns_ConversationID_StartedAt, @MJAIAgentRuns_ConversationID_CompletedAt, @MJAIAgentRuns_ConversationID_Success, @MJAIAgentRuns_ConversationID_ErrorMessage, @MJAIAgentRuns_ConversationID_ConversationID, @MJAIAgentRuns_ConversationID_UserID, @MJAIAgentRuns_ConversationID_Result, @MJAIAgentRuns_ConversationID_AgentState, @MJAIAgentRuns_ConversationID_TotalTokensUsed, @MJAIAgentRuns_ConversationID_TotalCost, @MJAIAgentRuns_ConversationID_TotalPromptTokensUsed, @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConversationID_TotalTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalCostRollup, @MJAIAgentRuns_ConversationID_ConversationDetailID, @MJAIAgentRuns_ConversationID_ConversationDetailSequence, @MJAIAgentRuns_ConversationID_CancellationReason, @MJAIAgentRuns_ConversationID_FinalStep, @MJAIAgentRuns_ConversationID_FinalPayload, @MJAIAgentRuns_ConversationID_Message, @MJAIAgentRuns_ConversationID_LastRunID, @MJAIAgentRuns_ConversationID_StartingPayload, @MJAIAgentRuns_ConversationID_TotalPromptIterations, @MJAIAgentRuns_ConversationID_ConfigurationID, @MJAIAgentRuns_ConversationID_OverrideModelID, @MJAIAgentRuns_ConversationID_OverrideVendorID, @MJAIAgentRuns_ConversationID_Data, @MJAIAgentRuns_ConversationID_Verbose, @MJAIAgentRuns_ConversationID_EffortLevel, @MJAIAgentRuns_ConversationID_RunName, @MJAIAgentRuns_ConversationID_Comments, @MJAIAgentRuns_ConversationID_ScheduledJobRunID, @MJAIAgentRuns_ConversationID_TestRunID, @MJAIAgentRuns_ConversationID_PrimaryScopeEntityID, @MJAIAgentRuns_ConversationID_PrimaryScopeRecordID, @MJAIAgentRuns_ConversationID_SecondaryScopes, @MJAIAgentRuns_ConversationID_ExternalReferenceID, @MJAIAgentRuns_ConversationID_CompanyID, @MJAIAgentRuns_ConversationID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConversationID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConversationID_LastHeartbeatAt, @MJAIAgentRuns_ConversationID_AgentSessionID, @MJAIAgentRuns_ConversationID_PlanMode, @MJAIAgentRuns_ConversationID_ExternalSessionID, @MJAIAgentRuns_ConversationID_ContinuationDepth, @MJAIAgentRuns_ConversationID_BoundActionParams

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_ConversationID_ConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_ConversationIDID, @AgentID = @MJAIAgentRuns_ConversationID_AgentID, @ParentRunID = @MJAIAgentRuns_ConversationID_ParentRunID, @Status = @MJAIAgentRuns_ConversationID_Status, @StartedAt = @MJAIAgentRuns_ConversationID_StartedAt, @CompletedAt = @MJAIAgentRuns_ConversationID_CompletedAt, @Success = @MJAIAgentRuns_ConversationID_Success, @ErrorMessage = @MJAIAgentRuns_ConversationID_ErrorMessage, @ConversationID_Clear = 1, @ConversationID = @MJAIAgentRuns_ConversationID_ConversationID, @UserID = @MJAIAgentRuns_ConversationID_UserID, @Result = @MJAIAgentRuns_ConversationID_Result, @AgentState = @MJAIAgentRuns_ConversationID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_ConversationID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_ConversationID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_ConversationID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_ConversationID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_ConversationID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_ConversationID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_ConversationID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_ConversationID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_ConversationID_CancellationReason, @FinalStep = @MJAIAgentRuns_ConversationID_FinalStep, @FinalPayload = @MJAIAgentRuns_ConversationID_FinalPayload, @Message = @MJAIAgentRuns_ConversationID_Message, @LastRunID = @MJAIAgentRuns_ConversationID_LastRunID, @StartingPayload = @MJAIAgentRuns_ConversationID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_ConversationID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_ConversationID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_ConversationID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_ConversationID_OverrideVendorID, @Data = @MJAIAgentRuns_ConversationID_Data, @Verbose = @MJAIAgentRuns_ConversationID_Verbose, @EffortLevel = @MJAIAgentRuns_ConversationID_EffortLevel, @RunName = @MJAIAgentRuns_ConversationID_RunName, @Comments = @MJAIAgentRuns_ConversationID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_ConversationID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_ConversationID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_ConversationID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_ConversationID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_ConversationID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_ConversationID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_ConversationID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_ConversationID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_ConversationID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_ConversationID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_ConversationID_AgentSessionID, @PlanMode = @MJAIAgentRuns_ConversationID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_ConversationID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_ConversationID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_ConversationID_BoundActionParams

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConversationID_cursor INTO @MJAIAgentRuns_ConversationIDID, @MJAIAgentRuns_ConversationID_AgentID, @MJAIAgentRuns_ConversationID_ParentRunID, @MJAIAgentRuns_ConversationID_Status, @MJAIAgentRuns_ConversationID_StartedAt, @MJAIAgentRuns_ConversationID_CompletedAt, @MJAIAgentRuns_ConversationID_Success, @MJAIAgentRuns_ConversationID_ErrorMessage, @MJAIAgentRuns_ConversationID_ConversationID, @MJAIAgentRuns_ConversationID_UserID, @MJAIAgentRuns_ConversationID_Result, @MJAIAgentRuns_ConversationID_AgentState, @MJAIAgentRuns_ConversationID_TotalTokensUsed, @MJAIAgentRuns_ConversationID_TotalCost, @MJAIAgentRuns_ConversationID_TotalPromptTokensUsed, @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConversationID_TotalTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConversationID_TotalCostRollup, @MJAIAgentRuns_ConversationID_ConversationDetailID, @MJAIAgentRuns_ConversationID_ConversationDetailSequence, @MJAIAgentRuns_ConversationID_CancellationReason, @MJAIAgentRuns_ConversationID_FinalStep, @MJAIAgentRuns_ConversationID_FinalPayload, @MJAIAgentRuns_ConversationID_Message, @MJAIAgentRuns_ConversationID_LastRunID, @MJAIAgentRuns_ConversationID_StartingPayload, @MJAIAgentRuns_ConversationID_TotalPromptIterations, @MJAIAgentRuns_ConversationID_ConfigurationID, @MJAIAgentRuns_ConversationID_OverrideModelID, @MJAIAgentRuns_ConversationID_OverrideVendorID, @MJAIAgentRuns_ConversationID_Data, @MJAIAgentRuns_ConversationID_Verbose, @MJAIAgentRuns_ConversationID_EffortLevel, @MJAIAgentRuns_ConversationID_RunName, @MJAIAgentRuns_ConversationID_Comments, @MJAIAgentRuns_ConversationID_ScheduledJobRunID, @MJAIAgentRuns_ConversationID_TestRunID, @MJAIAgentRuns_ConversationID_PrimaryScopeEntityID, @MJAIAgentRuns_ConversationID_PrimaryScopeRecordID, @MJAIAgentRuns_ConversationID_SecondaryScopes, @MJAIAgentRuns_ConversationID_ExternalReferenceID, @MJAIAgentRuns_ConversationID_CompanyID, @MJAIAgentRuns_ConversationID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConversationID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConversationID_LastHeartbeatAt, @MJAIAgentRuns_ConversationID_AgentSessionID, @MJAIAgentRuns_ConversationID_PlanMode, @MJAIAgentRuns_ConversationID_ExternalSessionID, @MJAIAgentRuns_ConversationID_ContinuationDepth, @MJAIAgentRuns_ConversationID_BoundActionParams
    END

    CLOSE cascade_update_MJAIAgentRuns_ConversationID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_ConversationID_cursor
    
    -- Cascade update on AIAgentSession using cursor to call spUpdateAIAgentSession
    DECLARE @MJAIAgentSessions_ConversationIDID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_UserID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_Status nvarchar(20)
    DECLARE @MJAIAgentSessions_ConversationID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_LastSessionID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_HostInstanceID nvarchar(200)
    DECLARE @MJAIAgentSessions_ConversationID_Config nvarchar(MAX)
    DECLARE @MJAIAgentSessions_ConversationID_LastActiveAt datetimeoffset
    DECLARE @MJAIAgentSessions_ConversationID_ClosedAt datetimeoffset
    DECLARE @MJAIAgentSessions_ConversationID_CloseReason nvarchar(20)
    DECLARE @MJAIAgentSessions_ConversationID_RecordingStartedAt datetimeoffset
    DECLARE @MJAIAgentSessions_ConversationID_LinkedEntityID uniqueidentifier
    DECLARE @MJAIAgentSessions_ConversationID_LinkedRecordID nvarchar(500)
    DECLARE cascade_update_MJAIAgentSessions_ConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [AgentID], [UserID], [Status], [ConversationID], [LastSessionID], [HostInstanceID], [Config], [LastActiveAt], [ClosedAt], [CloseReason], [RecordingStartedAt], [LinkedEntityID], [LinkedRecordID]
        FROM [${flyway:defaultSchema}].[AIAgentSession]
        WHERE [ConversationID] = @ID

    OPEN cascade_update_MJAIAgentSessions_ConversationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentSessions_ConversationID_cursor INTO @MJAIAgentSessions_ConversationIDID, @MJAIAgentSessions_ConversationID_AgentID, @MJAIAgentSessions_ConversationID_UserID, @MJAIAgentSessions_ConversationID_Status, @MJAIAgentSessions_ConversationID_ConversationID, @MJAIAgentSessions_ConversationID_LastSessionID, @MJAIAgentSessions_ConversationID_HostInstanceID, @MJAIAgentSessions_ConversationID_Config, @MJAIAgentSessions_ConversationID_LastActiveAt, @MJAIAgentSessions_ConversationID_ClosedAt, @MJAIAgentSessions_ConversationID_CloseReason, @MJAIAgentSessions_ConversationID_RecordingStartedAt, @MJAIAgentSessions_ConversationID_LinkedEntityID, @MJAIAgentSessions_ConversationID_LinkedRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentSessions_ConversationID_ConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentSession] @ID = @MJAIAgentSessions_ConversationIDID, @AgentID = @MJAIAgentSessions_ConversationID_AgentID, @UserID = @MJAIAgentSessions_ConversationID_UserID, @Status = @MJAIAgentSessions_ConversationID_Status, @ConversationID_Clear = 1, @ConversationID = @MJAIAgentSessions_ConversationID_ConversationID, @LastSessionID = @MJAIAgentSessions_ConversationID_LastSessionID, @HostInstanceID = @MJAIAgentSessions_ConversationID_HostInstanceID, @Config = @MJAIAgentSessions_ConversationID_Config, @LastActiveAt = @MJAIAgentSessions_ConversationID_LastActiveAt, @ClosedAt = @MJAIAgentSessions_ConversationID_ClosedAt, @CloseReason = @MJAIAgentSessions_ConversationID_CloseReason, @RecordingStartedAt = @MJAIAgentSessions_ConversationID_RecordingStartedAt, @LinkedEntityID = @MJAIAgentSessions_ConversationID_LinkedEntityID, @LinkedRecordID = @MJAIAgentSessions_ConversationID_LinkedRecordID

        FETCH NEXT FROM cascade_update_MJAIAgentSessions_ConversationID_cursor INTO @MJAIAgentSessions_ConversationIDID, @MJAIAgentSessions_ConversationID_AgentID, @MJAIAgentSessions_ConversationID_UserID, @MJAIAgentSessions_ConversationID_Status, @MJAIAgentSessions_ConversationID_ConversationID, @MJAIAgentSessions_ConversationID_LastSessionID, @MJAIAgentSessions_ConversationID_HostInstanceID, @MJAIAgentSessions_ConversationID_Config, @MJAIAgentSessions_ConversationID_LastActiveAt, @MJAIAgentSessions_ConversationID_ClosedAt, @MJAIAgentSessions_ConversationID_CloseReason, @MJAIAgentSessions_ConversationID_RecordingStartedAt, @MJAIAgentSessions_ConversationID_LinkedEntityID, @MJAIAgentSessions_ConversationID_LinkedRecordID
    END

    CLOSE cascade_update_MJAIAgentSessions_ConversationID_cursor
    DEALLOCATE cascade_update_MJAIAgentSessions_ConversationID_cursor
    
    -- Cascade update on AIAgentUserPolicy using cursor to call spUpdateAIAgentUserPolicy
    DECLARE @MJAIAgentUserPolicies_HomeConversationIDID uniqueidentifier
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_UserID uniqueidentifier
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_DisplayNameOverride nvarchar(100)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_PreferredPersonaID uniqueidentifier
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_Status nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_OnboardingStatus nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_OnboardedAt datetimeoffset
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_CoordinationMode nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_DefaultDataAccessMode nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_EmailChannelMode nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_PhoneChannelMode nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_MessagingChannelMode nvarchar(20)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_CalendarChannelMode nvarchar(30)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AllowInterAgentCoordination bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForExternalComms bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForFinancials bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForDestructiveActions bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AutoApproveAmountThreshold decimal(18, 2)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_EntityAccessRules nvarchar(MAX)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_ActionPolicyRules nvarchar(MAX)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_InstructionsOverride nvarchar(MAX)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_HomeConversationID uniqueidentifier
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AutoApplyOwnTaskSuggestions bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AutoApplyConfidenceThreshold decimal(5, 4)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_AutoApplyAllowedChangeTypes nvarchar(MAX)
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_MonitorOwnMailbox bit
    DECLARE @MJAIAgentUserPolicies_HomeConversationID_MonitorAgentMailbox bit
    DECLARE cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [AgentID], [UserID], [DisplayNameOverride], [PreferredPersonaID], [Status], [OnboardingStatus], [OnboardedAt], [CoordinationMode], [DefaultDataAccessMode], [EmailChannelMode], [PhoneChannelMode], [MessagingChannelMode], [CalendarChannelMode], [AllowInterAgentCoordination], [RequireApprovalForExternalComms], [RequireApprovalForFinancials], [RequireApprovalForDestructiveActions], [AutoApproveAmountThreshold], [EntityAccessRules], [ActionPolicyRules], [InstructionsOverride], [HomeConversationID], [AutoApplyOwnTaskSuggestions], [AutoApplyConfidenceThreshold], [AutoApplyAllowedChangeTypes], [MonitorOwnMailbox], [MonitorAgentMailbox]
        FROM [${flyway:defaultSchema}].[AIAgentUserPolicy]
        WHERE [HomeConversationID] = @ID

    OPEN cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor INTO @MJAIAgentUserPolicies_HomeConversationIDID, @MJAIAgentUserPolicies_HomeConversationID_AgentID, @MJAIAgentUserPolicies_HomeConversationID_UserID, @MJAIAgentUserPolicies_HomeConversationID_DisplayNameOverride, @MJAIAgentUserPolicies_HomeConversationID_PreferredPersonaID, @MJAIAgentUserPolicies_HomeConversationID_Status, @MJAIAgentUserPolicies_HomeConversationID_OnboardingStatus, @MJAIAgentUserPolicies_HomeConversationID_OnboardedAt, @MJAIAgentUserPolicies_HomeConversationID_CoordinationMode, @MJAIAgentUserPolicies_HomeConversationID_DefaultDataAccessMode, @MJAIAgentUserPolicies_HomeConversationID_EmailChannelMode, @MJAIAgentUserPolicies_HomeConversationID_PhoneChannelMode, @MJAIAgentUserPolicies_HomeConversationID_MessagingChannelMode, @MJAIAgentUserPolicies_HomeConversationID_CalendarChannelMode, @MJAIAgentUserPolicies_HomeConversationID_AllowInterAgentCoordination, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForExternalComms, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForFinancials, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForDestructiveActions, @MJAIAgentUserPolicies_HomeConversationID_AutoApproveAmountThreshold, @MJAIAgentUserPolicies_HomeConversationID_EntityAccessRules, @MJAIAgentUserPolicies_HomeConversationID_ActionPolicyRules, @MJAIAgentUserPolicies_HomeConversationID_InstructionsOverride, @MJAIAgentUserPolicies_HomeConversationID_HomeConversationID, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyOwnTaskSuggestions, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyConfidenceThreshold, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyAllowedChangeTypes, @MJAIAgentUserPolicies_HomeConversationID_MonitorOwnMailbox, @MJAIAgentUserPolicies_HomeConversationID_MonitorAgentMailbox

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentUserPolicies_HomeConversationID_HomeConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] @ID = @MJAIAgentUserPolicies_HomeConversationIDID, @AgentID = @MJAIAgentUserPolicies_HomeConversationID_AgentID, @UserID = @MJAIAgentUserPolicies_HomeConversationID_UserID, @DisplayNameOverride = @MJAIAgentUserPolicies_HomeConversationID_DisplayNameOverride, @PreferredPersonaID = @MJAIAgentUserPolicies_HomeConversationID_PreferredPersonaID, @Status = @MJAIAgentUserPolicies_HomeConversationID_Status, @OnboardingStatus = @MJAIAgentUserPolicies_HomeConversationID_OnboardingStatus, @OnboardedAt = @MJAIAgentUserPolicies_HomeConversationID_OnboardedAt, @CoordinationMode = @MJAIAgentUserPolicies_HomeConversationID_CoordinationMode, @DefaultDataAccessMode = @MJAIAgentUserPolicies_HomeConversationID_DefaultDataAccessMode, @EmailChannelMode = @MJAIAgentUserPolicies_HomeConversationID_EmailChannelMode, @PhoneChannelMode = @MJAIAgentUserPolicies_HomeConversationID_PhoneChannelMode, @MessagingChannelMode = @MJAIAgentUserPolicies_HomeConversationID_MessagingChannelMode, @CalendarChannelMode = @MJAIAgentUserPolicies_HomeConversationID_CalendarChannelMode, @AllowInterAgentCoordination = @MJAIAgentUserPolicies_HomeConversationID_AllowInterAgentCoordination, @RequireApprovalForExternalComms = @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForExternalComms, @RequireApprovalForFinancials = @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForFinancials, @RequireApprovalForDestructiveActions = @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForDestructiveActions, @AutoApproveAmountThreshold = @MJAIAgentUserPolicies_HomeConversationID_AutoApproveAmountThreshold, @EntityAccessRules = @MJAIAgentUserPolicies_HomeConversationID_EntityAccessRules, @ActionPolicyRules = @MJAIAgentUserPolicies_HomeConversationID_ActionPolicyRules, @InstructionsOverride = @MJAIAgentUserPolicies_HomeConversationID_InstructionsOverride, @HomeConversationID_Clear = 1, @HomeConversationID = @MJAIAgentUserPolicies_HomeConversationID_HomeConversationID, @AutoApplyOwnTaskSuggestions = @MJAIAgentUserPolicies_HomeConversationID_AutoApplyOwnTaskSuggestions, @AutoApplyConfidenceThreshold = @MJAIAgentUserPolicies_HomeConversationID_AutoApplyConfidenceThreshold, @AutoApplyAllowedChangeTypes = @MJAIAgentUserPolicies_HomeConversationID_AutoApplyAllowedChangeTypes, @MonitorOwnMailbox = @MJAIAgentUserPolicies_HomeConversationID_MonitorOwnMailbox, @MonitorAgentMailbox = @MJAIAgentUserPolicies_HomeConversationID_MonitorAgentMailbox

        FETCH NEXT FROM cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor INTO @MJAIAgentUserPolicies_HomeConversationIDID, @MJAIAgentUserPolicies_HomeConversationID_AgentID, @MJAIAgentUserPolicies_HomeConversationID_UserID, @MJAIAgentUserPolicies_HomeConversationID_DisplayNameOverride, @MJAIAgentUserPolicies_HomeConversationID_PreferredPersonaID, @MJAIAgentUserPolicies_HomeConversationID_Status, @MJAIAgentUserPolicies_HomeConversationID_OnboardingStatus, @MJAIAgentUserPolicies_HomeConversationID_OnboardedAt, @MJAIAgentUserPolicies_HomeConversationID_CoordinationMode, @MJAIAgentUserPolicies_HomeConversationID_DefaultDataAccessMode, @MJAIAgentUserPolicies_HomeConversationID_EmailChannelMode, @MJAIAgentUserPolicies_HomeConversationID_PhoneChannelMode, @MJAIAgentUserPolicies_HomeConversationID_MessagingChannelMode, @MJAIAgentUserPolicies_HomeConversationID_CalendarChannelMode, @MJAIAgentUserPolicies_HomeConversationID_AllowInterAgentCoordination, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForExternalComms, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForFinancials, @MJAIAgentUserPolicies_HomeConversationID_RequireApprovalForDestructiveActions, @MJAIAgentUserPolicies_HomeConversationID_AutoApproveAmountThreshold, @MJAIAgentUserPolicies_HomeConversationID_EntityAccessRules, @MJAIAgentUserPolicies_HomeConversationID_ActionPolicyRules, @MJAIAgentUserPolicies_HomeConversationID_InstructionsOverride, @MJAIAgentUserPolicies_HomeConversationID_HomeConversationID, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyOwnTaskSuggestions, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyConfidenceThreshold, @MJAIAgentUserPolicies_HomeConversationID_AutoApplyAllowedChangeTypes, @MJAIAgentUserPolicies_HomeConversationID_MonitorOwnMailbox, @MJAIAgentUserPolicies_HomeConversationID_MonitorAgentMailbox
    END

    CLOSE cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor
    DEALLOCATE cascade_update_MJAIAgentUserPolicies_HomeConversationID_cursor
    
    -- Cascade delete from AgentChannel using cursor to call spDeleteAgentChannel
    DECLARE @MJAgentChannels_IDID uniqueidentifier
    DECLARE cascade_delete_MJAgentChannels_ID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentChannel]
        WHERE [ID] = @ID
    
    OPEN cascade_delete_MJAgentChannels_ID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentChannels_ID_cursor INTO @MJAgentChannels_IDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentChannel] @ID = @MJAgentChannels_IDID
        
        FETCH NEXT FROM cascade_delete_MJAgentChannels_ID_cursor INTO @MJAgentChannels_IDID
    END
    
    CLOSE cascade_delete_MJAgentChannels_ID_cursor
    DEALLOCATE cascade_delete_MJAgentChannels_ID_cursor
    
    -- Cascade delete from Comment using cursor to call spDeleteComment
    DECLARE @MJComments_IDID uniqueidentifier
    DECLARE cascade_delete_MJComments_ID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[Comment]
        WHERE [ID] = @ID
    
    OPEN cascade_delete_MJComments_ID_cursor
    FETCH NEXT FROM cascade_delete_MJComments_ID_cursor INTO @MJComments_IDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteComment] @ID = @MJComments_IDID
        
        FETCH NEXT FROM cascade_delete_MJComments_ID_cursor INTO @MJComments_IDID
    END
    
    CLOSE cascade_delete_MJComments_ID_cursor
    DEALLOCATE cascade_delete_MJComments_ID_cursor
    
    -- Cascade delete from ConversationArtifact using cursor to call spDeleteConversationArtifact
    DECLARE @MJConversationArtifacts_ConversationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationArtifacts_ConversationID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationArtifact]
        WHERE [ConversationID] = @ID
    
    OPEN cascade_delete_MJConversationArtifacts_ConversationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationArtifacts_ConversationID_cursor INTO @MJConversationArtifacts_ConversationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationArtifact] @ID = @MJConversationArtifacts_ConversationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationArtifacts_ConversationID_cursor INTO @MJConversationArtifacts_ConversationIDID
    END
    
    CLOSE cascade_delete_MJConversationArtifacts_ConversationID_cursor
    DEALLOCATE cascade_delete_MJConversationArtifacts_ConversationID_cursor
    
    -- Cascade delete from ConversationBranch using cursor to call spDeleteConversationBranch
    DECLARE @MJConversationBranches_ConversationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationBranches_ConversationID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationBranch]
        WHERE [ConversationID] = @ID
    
    OPEN cascade_delete_MJConversationBranches_ConversationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationBranches_ConversationID_cursor INTO @MJConversationBranches_ConversationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationBranch] @ID = @MJConversationBranches_ConversationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationBranches_ConversationID_cursor INTO @MJConversationBranches_ConversationIDID
    END
    
    CLOSE cascade_delete_MJConversationBranches_ConversationID_cursor
    DEALLOCATE cascade_delete_MJConversationBranches_ConversationID_cursor
    
    -- Cascade delete from ConversationDetail using cursor to call spDeleteConversationDetail
    DECLARE @MJConversationDetails_ConversationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationDetails_ConversationID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationDetail]
        WHERE [ConversationID] = @ID
    
    OPEN cascade_delete_MJConversationDetails_ConversationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationDetails_ConversationID_cursor INTO @MJConversationDetails_ConversationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationDetail] @ID = @MJConversationDetails_ConversationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationDetails_ConversationID_cursor INTO @MJConversationDetails_ConversationIDID
    END
    
    CLOSE cascade_delete_MJConversationDetails_ConversationID_cursor
    DEALLOCATE cascade_delete_MJConversationDetails_ConversationID_cursor
    
    -- Cascade delete from ConversationSkill using cursor to call spDeleteConversationSkill
    DECLARE @MJConversationSkills_ConversationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationSkills_ConversationID_cursor CURSOR LOCAL FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationSkill]
        WHERE [ConversationID] = @ID
    
    OPEN cascade_delete_MJConversationSkills_ConversationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationSkills_ConversationID_cursor INTO @MJConversationSkills_ConversationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationSkill] @ID = @MJConversationSkills_ConversationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationSkills_ConversationID_cursor INTO @MJConversationSkills_ConversationIDID
    END
    
    CLOSE cascade_delete_MJConversationSkills_ConversationID_cursor
    DEALLOCATE cascade_delete_MJConversationSkills_ConversationID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_LastConversationIDID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_UserID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_ExternalID nvarchar(500)
    DECLARE @MJConversations_LastConversationID_Name nvarchar(255)
    DECLARE @MJConversations_LastConversationID_Description nvarchar(MAX)
    DECLARE @MJConversations_LastConversationID_IsArchived bit
    DECLARE @MJConversations_LastConversationID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_LastConversationID_DataContextID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_Status nvarchar(20)
    DECLARE @MJConversations_LastConversationID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_ProjectID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_IsPinned bit
    DECLARE @MJConversations_LastConversationID_TestRunID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_LastConversationID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_LastConversationID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_EgressID nvarchar(255)
    DECLARE @MJConversations_LastConversationID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_LastConversationID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_AnchorType nvarchar(30)
    DECLARE @MJConversations_LastConversationID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_LastConversationID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_LastConversationID_IsResolved bit
    DECLARE @MJConversations_LastConversationID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_LastConversationID_TypeID uniqueidentifier
    DECLARE @MJConversations_LastConversationID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_LastConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [LastConversationID] = @ID

    OPEN cascade_update_MJConversations_LastConversationID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_LastConversationID_cursor INTO @MJConversations_LastConversationIDID, @MJConversations_LastConversationID_UserID, @MJConversations_LastConversationID_ExternalID, @MJConversations_LastConversationID_Name, @MJConversations_LastConversationID_Description, @MJConversations_LastConversationID_IsArchived, @MJConversations_LastConversationID_LinkedEntityID, @MJConversations_LastConversationID_LinkedRecordID, @MJConversations_LastConversationID_DataContextID, @MJConversations_LastConversationID_Status, @MJConversations_LastConversationID_EnvironmentID, @MJConversations_LastConversationID_ProjectID, @MJConversations_LastConversationID_IsPinned, @MJConversations_LastConversationID_TestRunID, @MJConversations_LastConversationID_ApplicationScope, @MJConversations_LastConversationID_ApplicationID, @MJConversations_LastConversationID_DefaultAgentID, @MJConversations_LastConversationID_AdditionalData, @MJConversations_LastConversationID_RecordingFileID, @MJConversations_LastConversationID_EgressID, @MJConversations_LastConversationID_VisitorKey, @MJConversations_LastConversationID_LastConversationID, @MJConversations_LastConversationID_AnchorType, @MJConversations_LastConversationID_AnchorKey, @MJConversations_LastConversationID_AnchorMetadata, @MJConversations_LastConversationID_IsResolved, @MJConversations_LastConversationID_ResolvedByUserID, @MJConversations_LastConversationID_ResolvedAt, @MJConversations_LastConversationID_TypeID, @MJConversations_LastConversationID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_LastConversationID_LastConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_LastConversationIDID, @UserID = @MJConversations_LastConversationID_UserID, @ExternalID = @MJConversations_LastConversationID_ExternalID, @Name = @MJConversations_LastConversationID_Name, @Description = @MJConversations_LastConversationID_Description, @IsArchived = @MJConversations_LastConversationID_IsArchived, @LinkedEntityID = @MJConversations_LastConversationID_LinkedEntityID, @LinkedRecordID = @MJConversations_LastConversationID_LinkedRecordID, @DataContextID = @MJConversations_LastConversationID_DataContextID, @Status = @MJConversations_LastConversationID_Status, @EnvironmentID = @MJConversations_LastConversationID_EnvironmentID, @ProjectID = @MJConversations_LastConversationID_ProjectID, @IsPinned = @MJConversations_LastConversationID_IsPinned, @TestRunID = @MJConversations_LastConversationID_TestRunID, @ApplicationScope = @MJConversations_LastConversationID_ApplicationScope, @ApplicationID = @MJConversations_LastConversationID_ApplicationID, @DefaultAgentID = @MJConversations_LastConversationID_DefaultAgentID, @AdditionalData = @MJConversations_LastConversationID_AdditionalData, @RecordingFileID = @MJConversations_LastConversationID_RecordingFileID, @EgressID = @MJConversations_LastConversationID_EgressID, @VisitorKey = @MJConversations_LastConversationID_VisitorKey, @LastConversationID_Clear = 1, @LastConversationID = @MJConversations_LastConversationID_LastConversationID, @AnchorType = @MJConversations_LastConversationID_AnchorType, @AnchorKey = @MJConversations_LastConversationID_AnchorKey, @AnchorMetadata = @MJConversations_LastConversationID_AnchorMetadata, @IsResolved = @MJConversations_LastConversationID_IsResolved, @ResolvedByUserID = @MJConversations_LastConversationID_ResolvedByUserID, @ResolvedAt = @MJConversations_LastConversationID_ResolvedAt, @TypeID = @MJConversations_LastConversationID_TypeID, @ParentID = @MJConversations_LastConversationID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_LastConversationID_cursor INTO @MJConversations_LastConversationIDID, @MJConversations_LastConversationID_UserID, @MJConversations_LastConversationID_ExternalID, @MJConversations_LastConversationID_Name, @MJConversations_LastConversationID_Description, @MJConversations_LastConversationID_IsArchived, @MJConversations_LastConversationID_LinkedEntityID, @MJConversations_LastConversationID_LinkedRecordID, @MJConversations_LastConversationID_DataContextID, @MJConversations_LastConversationID_Status, @MJConversations_LastConversationID_EnvironmentID, @MJConversations_LastConversationID_ProjectID, @MJConversations_LastConversationID_IsPinned, @MJConversations_LastConversationID_TestRunID, @MJConversations_LastConversationID_ApplicationScope, @MJConversations_LastConversationID_ApplicationID, @MJConversations_LastConversationID_DefaultAgentID, @MJConversations_LastConversationID_AdditionalData, @MJConversations_LastConversationID_RecordingFileID, @MJConversations_LastConversationID_EgressID, @MJConversations_LastConversationID_VisitorKey, @MJConversations_LastConversationID_LastConversationID, @MJConversations_LastConversationID_AnchorType, @MJConversations_LastConversationID_AnchorKey, @MJConversations_LastConversationID_AnchorMetadata, @MJConversations_LastConversationID_IsResolved, @MJConversations_LastConversationID_ResolvedByUserID, @MJConversations_LastConversationID_ResolvedAt, @MJConversations_LastConversationID_TypeID, @MJConversations_LastConversationID_ParentID
    END

    CLOSE cascade_update_MJConversations_LastConversationID_cursor
    DEALLOCATE cascade_update_MJConversations_LastConversationID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_ParentIDID uniqueidentifier
    DECLARE @MJConversations_ParentID_UserID uniqueidentifier
    DECLARE @MJConversations_ParentID_ExternalID nvarchar(500)
    DECLARE @MJConversations_ParentID_Name nvarchar(255)
    DECLARE @MJConversations_ParentID_Description nvarchar(MAX)
    DECLARE @MJConversations_ParentID_IsArchived bit
    DECLARE @MJConversations_ParentID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_ParentID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_ParentID_DataContextID uniqueidentifier
    DECLARE @MJConversations_ParentID_Status nvarchar(20)
    DECLARE @MJConversations_ParentID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_ParentID_ProjectID uniqueidentifier
    DECLARE @MJConversations_ParentID_IsPinned bit
    DECLARE @MJConversations_ParentID_TestRunID uniqueidentifier
    DECLARE @MJConversations_ParentID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_ParentID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_ParentID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_ParentID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_ParentID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_ParentID_EgressID nvarchar(255)
    DECLARE @MJConversations_ParentID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_ParentID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_ParentID_AnchorType nvarchar(30)
    DECLARE @MJConversations_ParentID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_ParentID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_ParentID_IsResolved bit
    DECLARE @MJConversations_ParentID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_ParentID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_ParentID_TypeID uniqueidentifier
    DECLARE @MJConversations_ParentID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_ParentID_cursor CURSOR LOCAL FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJConversations_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_ParentID_cursor INTO @MJConversations_ParentIDID, @MJConversations_ParentID_UserID, @MJConversations_ParentID_ExternalID, @MJConversations_ParentID_Name, @MJConversations_ParentID_Description, @MJConversations_ParentID_IsArchived, @MJConversations_ParentID_LinkedEntityID, @MJConversations_ParentID_LinkedRecordID, @MJConversations_ParentID_DataContextID, @MJConversations_ParentID_Status, @MJConversations_ParentID_EnvironmentID, @MJConversations_ParentID_ProjectID, @MJConversations_ParentID_IsPinned, @MJConversations_ParentID_TestRunID, @MJConversations_ParentID_ApplicationScope, @MJConversations_ParentID_ApplicationID, @MJConversations_ParentID_DefaultAgentID, @MJConversations_ParentID_AdditionalData, @MJConversations_ParentID_RecordingFileID, @MJConversations_ParentID_EgressID, @MJConversations_ParentID_VisitorKey, @MJConversations_ParentID_LastConversationID, @MJConversations_ParentID_AnchorType, @MJConversations_ParentID_AnchorKey, @MJConversations_ParentID_AnchorMetadata, @MJConversations_ParentID_IsResolved, @MJConversations_ParentID_ResolvedByUserID, @MJConversations_ParentID_ResolvedAt, @MJConversations_ParentID_TypeID, @MJConversations_ParentID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_ParentIDID, @UserID = @MJConversations_ParentID_UserID, @ExternalID = @MJConversations_ParentID_ExternalID, @Name = @MJConversations_ParentID_Name, @Description = @MJConversations_ParentID_Description, @IsArchived = @MJConversations_ParentID_IsArchived, @LinkedEntityID = @MJConversations_ParentID_LinkedEntityID, @LinkedRecordID = @MJConversations_ParentID_LinkedRecordID, @DataContextID = @MJConversations_ParentID_DataContextID, @Status = @MJConversations_ParentID_Status, @EnvironmentID = @MJConversations_ParentID_EnvironmentID, @ProjectID = @MJConversations_ParentID_ProjectID, @IsPinned = @MJConversations_ParentID_IsPinned, @TestRunID = @MJConversations_ParentID_TestRunID, @ApplicationScope = @MJConversations_ParentID_ApplicationScope, @ApplicationID = @MJConversations_ParentID_ApplicationID, @DefaultAgentID = @MJConversations_ParentID_DefaultAgentID, @AdditionalData = @MJConversations_ParentID_AdditionalData, @RecordingFileID = @MJConversations_ParentID_RecordingFileID, @EgressID = @MJConversations_ParentID_EgressID, @VisitorKey = @MJConversations_ParentID_VisitorKey, @LastConversationID = @MJConversations_ParentID_LastConversationID, @AnchorType = @MJConversations_ParentID_AnchorType, @AnchorKey = @MJConversations_ParentID_AnchorKey, @AnchorMetadata = @MJConversations_ParentID_AnchorMetadata, @IsResolved = @MJConversations_ParentID_IsResolved, @ResolvedByUserID = @MJConversations_ParentID_ResolvedByUserID, @ResolvedAt = @MJConversations_ParentID_ResolvedAt, @TypeID = @MJConversations_ParentID_TypeID, @ParentID_Clear = 1, @ParentID = @MJConversations_ParentID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_ParentID_cursor INTO @MJConversations_ParentIDID, @MJConversations_ParentID_UserID, @MJConversations_ParentID_ExternalID, @MJConversations_ParentID_Name, @MJConversations_ParentID_Description, @MJConversations_ParentID_IsArchived, @MJConversations_ParentID_LinkedEntityID, @MJConversations_ParentID_LinkedRecordID, @MJConversations_ParentID_DataContextID, @MJConversations_ParentID_Status, @MJConversations_ParentID_EnvironmentID, @MJConversations_ParentID_ProjectID, @MJConversations_ParentID_IsPinned, @MJConversations_ParentID_TestRunID, @MJConversations_ParentID_ApplicationScope, @MJConversations_ParentID_ApplicationID, @MJConversations_ParentID_DefaultAgentID, @MJConversations_ParentID_AdditionalData, @MJConversations_ParentID_RecordingFileID, @MJConversations_ParentID_EgressID, @MJConversations_ParentID_VisitorKey, @MJConversations_ParentID_LastConversationID, @MJConversations_ParentID_AnchorType, @MJConversations_ParentID_AnchorKey, @MJConversations_ParentID_AnchorMetadata, @MJConversations_ParentID_IsResolved, @MJConversations_ParentID_ResolvedByUserID, @MJConversations_ParentID_ResolvedAt, @MJConversations_ParentID_TypeID, @MJConversations_ParentID_ParentID
    END

    CLOSE cascade_update_MJConversations_ParentID_cursor
    DEALLOCATE cascade_update_MJConversations_ParentID_cursor
    
    -- Cascade update on Meeting using cursor to call spUpdateMeeting
    DECLARE @MJMeetings_ConversationIDID uniqueidentifier
    DECLARE @MJMeetings_ConversationID_Title nvarchar(255)
    DECLARE @MJMeetings_ConversationID_Description nvarchar(MAX)
    DECLARE @MJMeetings_ConversationID_HostUserID uniqueidentifier
    DECLARE @MJMeetings_ConversationID_RoomName nvarchar(255)
    DECLARE @MJMeetings_ConversationID_Status nvarchar(20)
    DECLARE @MJMeetings_ConversationID_ScheduledStartAt datetimeoffset
    DECLARE @MJMeetings_ConversationID_ScheduledEndAt datetimeoffset
    DECLARE @MJMeetings_ConversationID_StartedAt datetimeoffset
    DECLARE @MJMeetings_ConversationID_EndedAt datetimeoffset
    DECLARE @MJMeetings_ConversationID_AllowPhoneDialIn bit
    DECLARE @MJMeetings_ConversationID_DialInPhoneNumberID uniqueidentifier
    DECLARE @MJMeetings_ConversationID_DialInCode nvarchar(20)
    DECLARE @MJMeetings_ConversationID_RecordingPolicy nvarchar(20)
    DECLARE @MJMeetings_ConversationID_ConversationID uniqueidentifier
    DECLARE cascade_update_MJMeetings_ConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [Title], [Description], [HostUserID], [RoomName], [Status], [ScheduledStartAt], [ScheduledEndAt], [StartedAt], [EndedAt], [AllowPhoneDialIn], [DialInPhoneNumberID], [DialInCode], [RecordingPolicy], [ConversationID]
        FROM [${flyway:defaultSchema}].[Meeting]
        WHERE [ConversationID] = @ID

    OPEN cascade_update_MJMeetings_ConversationID_cursor
    FETCH NEXT FROM cascade_update_MJMeetings_ConversationID_cursor INTO @MJMeetings_ConversationIDID, @MJMeetings_ConversationID_Title, @MJMeetings_ConversationID_Description, @MJMeetings_ConversationID_HostUserID, @MJMeetings_ConversationID_RoomName, @MJMeetings_ConversationID_Status, @MJMeetings_ConversationID_ScheduledStartAt, @MJMeetings_ConversationID_ScheduledEndAt, @MJMeetings_ConversationID_StartedAt, @MJMeetings_ConversationID_EndedAt, @MJMeetings_ConversationID_AllowPhoneDialIn, @MJMeetings_ConversationID_DialInPhoneNumberID, @MJMeetings_ConversationID_DialInCode, @MJMeetings_ConversationID_RecordingPolicy, @MJMeetings_ConversationID_ConversationID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJMeetings_ConversationID_ConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateMeeting] @ID = @MJMeetings_ConversationIDID, @Title = @MJMeetings_ConversationID_Title, @Description = @MJMeetings_ConversationID_Description, @HostUserID = @MJMeetings_ConversationID_HostUserID, @RoomName = @MJMeetings_ConversationID_RoomName, @Status = @MJMeetings_ConversationID_Status, @ScheduledStartAt = @MJMeetings_ConversationID_ScheduledStartAt, @ScheduledEndAt = @MJMeetings_ConversationID_ScheduledEndAt, @StartedAt = @MJMeetings_ConversationID_StartedAt, @EndedAt = @MJMeetings_ConversationID_EndedAt, @AllowPhoneDialIn = @MJMeetings_ConversationID_AllowPhoneDialIn, @DialInPhoneNumberID = @MJMeetings_ConversationID_DialInPhoneNumberID, @DialInCode = @MJMeetings_ConversationID_DialInCode, @RecordingPolicy = @MJMeetings_ConversationID_RecordingPolicy, @ConversationID_Clear = 1, @ConversationID = @MJMeetings_ConversationID_ConversationID

        FETCH NEXT FROM cascade_update_MJMeetings_ConversationID_cursor INTO @MJMeetings_ConversationIDID, @MJMeetings_ConversationID_Title, @MJMeetings_ConversationID_Description, @MJMeetings_ConversationID_HostUserID, @MJMeetings_ConversationID_RoomName, @MJMeetings_ConversationID_Status, @MJMeetings_ConversationID_ScheduledStartAt, @MJMeetings_ConversationID_ScheduledEndAt, @MJMeetings_ConversationID_StartedAt, @MJMeetings_ConversationID_EndedAt, @MJMeetings_ConversationID_AllowPhoneDialIn, @MJMeetings_ConversationID_DialInPhoneNumberID, @MJMeetings_ConversationID_DialInCode, @MJMeetings_ConversationID_RecordingPolicy, @MJMeetings_ConversationID_ConversationID
    END

    CLOSE cascade_update_MJMeetings_ConversationID_cursor
    DEALLOCATE cascade_update_MJMeetings_ConversationID_cursor
    
    -- Cascade update on UserRoutine using cursor to call spUpdateUserRoutine
    DECLARE @MJUserRoutines_ConversationIDID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_UserID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_EnvironmentID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_Name nvarchar(255)
    DECLARE @MJUserRoutines_ConversationID_Description nvarchar(MAX)
    DECLARE @MJUserRoutines_ConversationID_Status nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_RoutineType nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_TargetType nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_TargetID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_InitialMessage nvarchar(MAX)
    DECLARE @MJUserRoutines_ConversationID_StartingPayload nvarchar(MAX)
    DECLARE @MJUserRoutines_ConversationID_RequestedSkillIDs nvarchar(MAX)
    DECLARE @MJUserRoutines_ConversationID_CronExpression nvarchar(100)
    DECLARE @MJUserRoutines_ConversationID_StartAt datetimeoffset
    DECLARE @MJUserRoutines_ConversationID_EndAt datetimeoffset
    DECLARE @MJUserRoutines_ConversationID_NotificationTemplateID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_Timezone nvarchar(100)
    DECLARE @MJUserRoutines_ConversationID_NextRunAt datetimeoffset
    DECLARE @MJUserRoutines_ConversationID_LastRunAt datetimeoffset
    DECLARE @MJUserRoutines_ConversationID_LastRunStatus nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_LastResultHash nvarchar(100)
    DECLARE @MJUserRoutines_ConversationID_NotifyCondition nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_NotifyViaInApp bit
    DECLARE @MJUserRoutines_ConversationID_NotifyViaEmail bit
    DECLARE @MJUserRoutines_ConversationID_ConversationID uniqueidentifier
    DECLARE @MJUserRoutines_ConversationID_ScheduleMode nvarchar(20)
    DECLARE @MJUserRoutines_ConversationID_WakeConfiguration nvarchar(MAX)
    DECLARE @MJUserRoutines_ConversationID_LastCheckedAt datetimeoffset
    DECLARE @MJUserRoutines_ConversationID_AgentConfigurationID uniqueidentifier
    DECLARE cascade_update_MJUserRoutines_ConversationID_cursor CURSOR LOCAL FOR
        SELECT [ID], [UserID], [EnvironmentID], [Name], [Description], [Status], [RoutineType], [TargetType], [TargetID], [InitialMessage], [StartingPayload], [RequestedSkillIDs], [CronExpression], [StartAt], [EndAt], [NotificationTemplateID], [Timezone], [NextRunAt], [LastRunAt], [LastRunStatus], [LastResultHash], [NotifyCondition], [NotifyViaInApp], [NotifyViaEmail], [ConversationID], [ScheduleMode], [WakeConfiguration], [LastCheckedAt], [AgentConfigurationID]
        FROM [${flyway:defaultSchema}].[UserRoutine]
        WHERE [ConversationID] = @ID

    OPEN cascade_update_MJUserRoutines_ConversationID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutines_ConversationID_cursor INTO @MJUserRoutines_ConversationIDID, @MJUserRoutines_ConversationID_UserID, @MJUserRoutines_ConversationID_EnvironmentID, @MJUserRoutines_ConversationID_Name, @MJUserRoutines_ConversationID_Description, @MJUserRoutines_ConversationID_Status, @MJUserRoutines_ConversationID_RoutineType, @MJUserRoutines_ConversationID_TargetType, @MJUserRoutines_ConversationID_TargetID, @MJUserRoutines_ConversationID_InitialMessage, @MJUserRoutines_ConversationID_StartingPayload, @MJUserRoutines_ConversationID_RequestedSkillIDs, @MJUserRoutines_ConversationID_CronExpression, @MJUserRoutines_ConversationID_StartAt, @MJUserRoutines_ConversationID_EndAt, @MJUserRoutines_ConversationID_NotificationTemplateID, @MJUserRoutines_ConversationID_Timezone, @MJUserRoutines_ConversationID_NextRunAt, @MJUserRoutines_ConversationID_LastRunAt, @MJUserRoutines_ConversationID_LastRunStatus, @MJUserRoutines_ConversationID_LastResultHash, @MJUserRoutines_ConversationID_NotifyCondition, @MJUserRoutines_ConversationID_NotifyViaInApp, @MJUserRoutines_ConversationID_NotifyViaEmail, @MJUserRoutines_ConversationID_ConversationID, @MJUserRoutines_ConversationID_ScheduleMode, @MJUserRoutines_ConversationID_WakeConfiguration, @MJUserRoutines_ConversationID_LastCheckedAt, @MJUserRoutines_ConversationID_AgentConfigurationID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutines_ConversationID_ConversationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutine] @ID = @MJUserRoutines_ConversationIDID, @UserID = @MJUserRoutines_ConversationID_UserID, @EnvironmentID = @MJUserRoutines_ConversationID_EnvironmentID, @Name = @MJUserRoutines_ConversationID_Name, @Description = @MJUserRoutines_ConversationID_Description, @Status = @MJUserRoutines_ConversationID_Status, @RoutineType = @MJUserRoutines_ConversationID_RoutineType, @TargetType = @MJUserRoutines_ConversationID_TargetType, @TargetID = @MJUserRoutines_ConversationID_TargetID, @InitialMessage = @MJUserRoutines_ConversationID_InitialMessage, @StartingPayload = @MJUserRoutines_ConversationID_StartingPayload, @RequestedSkillIDs = @MJUserRoutines_ConversationID_RequestedSkillIDs, @CronExpression = @MJUserRoutines_ConversationID_CronExpression, @StartAt = @MJUserRoutines_ConversationID_StartAt, @EndAt = @MJUserRoutines_ConversationID_EndAt, @NotificationTemplateID = @MJUserRoutines_ConversationID_NotificationTemplateID, @Timezone = @MJUserRoutines_ConversationID_Timezone, @NextRunAt = @MJUserRoutines_ConversationID_NextRunAt, @LastRunAt = @MJUserRoutines_ConversationID_LastRunAt, @LastRunStatus = @MJUserRoutines_ConversationID_LastRunStatus, @LastResultHash = @MJUserRoutines_ConversationID_LastResultHash, @NotifyCondition = @MJUserRoutines_ConversationID_NotifyCondition, @NotifyViaInApp = @MJUserRoutines_ConversationID_NotifyViaInApp, @NotifyViaEmail = @MJUserRoutines_ConversationID_NotifyViaEmail, @ConversationID_Clear = 1, @ConversationID = @MJUserRoutines_ConversationID_ConversationID, @ScheduleMode = @MJUserRoutines_ConversationID_ScheduleMode, @WakeConfiguration = @MJUserRoutines_ConversationID_WakeConfiguration, @LastCheckedAt = @MJUserRoutines_ConversationID_LastCheckedAt, @AgentConfigurationID = @MJUserRoutines_ConversationID_AgentConfigurationID

        FETCH NEXT FROM cascade_update_MJUserRoutines_ConversationID_cursor INTO @MJUserRoutines_ConversationIDID, @MJUserRoutines_ConversationID_UserID, @MJUserRoutines_ConversationID_EnvironmentID, @MJUserRoutines_ConversationID_Name, @MJUserRoutines_ConversationID_Description, @MJUserRoutines_ConversationID_Status, @MJUserRoutines_ConversationID_RoutineType, @MJUserRoutines_ConversationID_TargetType, @MJUserRoutines_ConversationID_TargetID, @MJUserRoutines_ConversationID_InitialMessage, @MJUserRoutines_ConversationID_StartingPayload, @MJUserRoutines_ConversationID_RequestedSkillIDs, @MJUserRoutines_ConversationID_CronExpression, @MJUserRoutines_ConversationID_StartAt, @MJUserRoutines_ConversationID_EndAt, @MJUserRoutines_ConversationID_NotificationTemplateID, @MJUserRoutines_ConversationID_Timezone, @MJUserRoutines_ConversationID_NextRunAt, @MJUserRoutines_ConversationID_LastRunAt, @MJUserRoutines_ConversationID_LastRunStatus, @MJUserRoutines_ConversationID_LastResultHash, @MJUserRoutines_ConversationID_NotifyCondition, @MJUserRoutines_ConversationID_NotifyViaInApp, @MJUserRoutines_ConversationID_NotifyViaEmail, @MJUserRoutines_ConversationID_ConversationID, @MJUserRoutines_ConversationID_ScheduleMode, @MJUserRoutines_ConversationID_WakeConfiguration, @MJUserRoutines_ConversationID_LastCheckedAt, @MJUserRoutines_ConversationID_AgentConfigurationID
    END

    CLOSE cascade_update_MJUserRoutines_ConversationID_cursor
    DEALLOCATE cascade_update_MJUserRoutines_ConversationID_cursor
    

    UPDATE
        [${flyway:defaultSchema}].[Conversation]
    SET
        __mj_DeletedAt = GETUTCDATE()
    WHERE
        [ID] = @ID
        AND __mj_DeletedAt IS NULL -- don't update the record if it's already been deleted via a soft delete

    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record

    IF @StartedTran = 1
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @StartedTran = 1 AND XACT_STATE() <> 0
            ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];

/* spDelete Permissions for MJ: Conversations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_UI]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];
