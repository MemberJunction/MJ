-- =============================================================================
-- Ownership Trigger Alignment, True Soft-Delete for Conversations, and Hardening
-- (Post-Merge Fixes F1–F3, B1–B2, SF1–SF2)
--
-- F1 / B1 / B2 (R6): Enable MJ Core true soft-delete (DeleteType = 'Soft',
--   CascadeDeletes = 0, AllowRecordMerge = 1, __mj_DeletedAt) on MJ: Conversations
--   so owner deletes preserve all child conversation records intact and hide them
--   via vwConversations and child RLS filters (restore brings everything back).
--   Inline UPDATE Entity is required here because the baked vwConversations and
--   spDeleteConversation definitions below depend on DeleteType = 'Soft' and
--   CascadeDeletes = 0. Filtered index IDX_RLS_Conversation_UserID_CreatedAt_Active
--   is built offline (standard for Flyway transactional migrations; plan a brief
--   write lock on very large Conversation tables).
--   Align AIAgentRun and NotetakerSession triggers so caller-owned detach
--   (own X -> NULL) and caller-owned first-bind (NULL -> own active X, verifying
--   both child and target parent ownership per SF2) succeed while direct X -> Y
--   reassignment and cross-owner bind/detach are rejected.
-- SF1: Block updates to soft-deleted Conversation rows (except owner restore) and
--   block inserts/updates on Conversation-linked child tables targeting a
--   soft-deleted Conversation.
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
    @value = N'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows and their children are hidden from reads while retained intact for observability and restore.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Conversation',
    @level2type = N'COLUMN', @level2name = N'__mj_DeletedAt';
GO

UPDATE [${flyway:defaultSchema}].[Entity]
   SET [DeleteType] = N'Soft',
       [CascadeDeletes] = 0,
       [AllowRecordMerge] = 1
 WHERE [Name] = N'MJ: Conversations';
GO

-- F1 (R6) + F6: Filtered covering index keeping active conversation list queries on an Index Seek
-- now that vwConversations filters WHERE __mj_DeletedAt IS NULL.
SET QUOTED_IDENTIFIER ON;
GO
CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_UserID_CreatedAt_Active]
    ON [${flyway:defaultSchema}].[Conversation] ([UserID], [__mj_CreatedAt] DESC)
    INCLUDE ([Name], [AnchorType], [LinkedEntityID], [LinkedRecordID], [TypeID], [ParentID], [ProjectID], [AdditionalData], [ExternalID], [__mj_DeletedAt])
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

-- SF1: Fast PK-seek helper (WITH EXECUTE AS OWNER) returning 1 iff the specified
-- Conversation row is soft-deleted (__mj_DeletedAt IS NOT NULL). Running as OWNER
-- performs a single clustered PK seek without re-evaluating Conversation's multi-branch
-- RLS filter predicate on every child INSERT/UPDATE.
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](@ConversationID UNIQUEIDENTIFIER)
RETURNS BIT
WITH EXECUTE AS OWNER
AS
BEGIN
    IF @ConversationID IS NULL RETURN CAST(0 AS BIT);
    IF EXISTS (
        SELECT 1
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [ID] = @ConversationID
          AND [__mj_DeletedAt] IS NOT NULL
    )
        RETURN CAST(1 AS BIT);
    RETURN CAST(0 AS BIT);
END
GO

-- Ownership chaining allows triggers owned by dbo in ${flyway:defaultSchema} to call
-- fn_mj_rls_is_conversation_soft_deleted without granting EXECUTE to PUBLIC.
REVOKE EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted] FROM PUBLIC;
GO

-- SF1: Metadata helper (WITH EXECUTE AS OWNER) resolving the object_id of a schema trigger
-- so least-privilege EXECUTE-only callers (e.g., cdp_UI calling spDeleteConversation without
-- direct table grants or VIEW DEFINITION) still resolve trgUpdate* for TRIGGER_NESTLEVEL checks.
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_trigger_object_id](@TriggerName NVARCHAR(128))
RETURNS INT
WITH EXECUTE AS OWNER
AS
BEGIN
    RETURN OBJECT_ID(N'[${flyway:defaultSchema}].' + QUOTENAME(@TriggerName), N'TR');
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_trigger_object_id] TO PUBLIC;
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
    -- Skip nested re-entry from CodeGen's AFTER UPDATE timestamp trigger (trgUpdateConversation)
    -- so soft-delete (__mj_DeletedAt: NULL -> non-NULL) does not self-reject when __mj_UpdatedAt is stamped.
    DECLARE @tsTrigId INT = [${flyway:defaultSchema}].[fn_mj_rls_trigger_object_id](N'trgUpdateConversation');
    IF @tsTrigId IS NOT NULL AND TRIGGER_NESTLEVEL(@tsTrigId) > 0
        RETURN;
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

    -- SF1: Reject any modification to an already soft-deleted Conversation unless the owner is restoring it (__mj_DeletedAt -> NULL).
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[__mj_DeletedAt] IS NOT NULL
          AND i.[__mj_DeletedAt] IS NOT NULL
    )
    BEGIN
        THROW 51002, N'Soft-deleted Conversation rows cannot be modified unless being restored by the owner.', 1;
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

-- 2. ConversationDetail: immutable ID, ConversationID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetail_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetail]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetail') = 0 RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 3. ConversationBranch: immutable ID, ConversationID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationBranch_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationBranch]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationBranch') = 0 RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 4. ConversationArtifact: immutable ID, ConversationID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationArtifact]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationArtifact') = 0 RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 5. ConversationDetailAttachment: immutable ID, ConversationDetailID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailAttachment_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailAttachment]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailAttachment') = 0 RETURN;

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN [${flyway:defaultSchema}].[ConversationDetail] cd ON cd.[ID] = i.[ConversationDetailID]
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](cd.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 6. ConversationDetailArtifact: immutable ID, ConversationDetailID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailArtifact]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailArtifact') = 0 RETURN;

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN [${flyway:defaultSchema}].[ConversationDetail] cd ON cd.[ID] = i.[ConversationDetailID]
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](cd.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 7. ConversationDetailRating: immutable ID, ConversationDetailID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailRating_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailRating]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'ConversationDetailRating') = 0 RETURN;

    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN [${flyway:defaultSchema}].[ConversationDetail] cd ON cd.[ID] = i.[ConversationDetailID]
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](cd.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

-- 8. AIAgentRun: immutable ID and UserID; block INSERT/UPDATE targeting soft-deleted Conversation (SF1);
--    ConversationID permits caller-owned first-bind (NULL -> own active X, checking both child UserID and
--    target Conversation.UserID per SF2) and caller-owned detach (own X -> NULL), rejecting X -> Y reassignment (F1/B1/N2).
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIAgentRun]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    -- Skip nested re-entry from CodeGen's AFTER UPDATE timestamp trigger (trgUpdateAIAgentRun)
    -- so outer UPDATE validation (including first-bind checks) runs with original deleted/inserted state.
    DECLARE @tsTrigId INT = [${flyway:defaultSchema}].[fn_mj_rls_trigger_object_id](N'trgUpdateAIAgentRun');
    IF @tsTrigId IS NOT NULL AND TRIGGER_NESTLEVEL(@tsTrigId) > 0
        RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AIAgentRun') = 0 RETURN;

    -- SF1: Reject INSERT of an AIAgentRun pointing at a soft-deleted Conversation.
    IF NOT EXISTS (SELECT 1 FROM deleted)
    BEGIN
        IF EXISTS (
            SELECT 1 FROM inserted i
            WHERE i.[ConversationID] IS NOT NULL
              AND [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[ConversationID]) = 1
        )
        BEGIN
            THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
        END
        RETURN;
    END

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

    -- F1 (B1 + SF2): Binding a previously NULL ConversationID requires the caller to own BOTH this AIAgentRun
    -- and an active (non-soft-deleted) target Conversation.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[ConversationID] IS NULL
          AND i.[ConversationID] IS NOT NULL
          AND (
              d.[UserID] IS NULL
              OR @callerUserId = N''
              OR LOWER(CONVERT(NVARCHAR(36), d.[UserID])) <> @callerUserId
              OR NOT EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[Conversation] c
                  WHERE c.[ID] = i.[ConversationID]
                    AND LOWER(CONVERT(NVARCHAR(36), c.[UserID])) = @callerUserId
                    AND c.[__mj_DeletedAt] IS NULL
              )
          )
    )
    BEGIN
        THROW 51002, N'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user.', 1;
    END

    -- SF1: Reject updates to a finalized AIAgentRun attached to a soft-deleted Conversation,
    -- while allowing an in-flight run (Running/Paused/AwaitingFeedback) to save its completion state.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE i.[ConversationID] IS NOT NULL
          AND COALESCE(d.[Status], N'') NOT IN (N'Running', N'Paused', N'AwaitingFeedback')
          AND [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[ConversationID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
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

-- 11. AgentChannelParticipant: immutable ID, AgentChannelID, UserID; block writes targeting soft-deleted Conversation (SF1)
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF [${flyway:defaultSchema}].[fn_mj_rls_is_table_enforced](N'AgentChannelParticipant') = 0 RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i
        WHERE [${flyway:defaultSchema}].[fn_mj_rls_is_conversation_soft_deleted](i.[AgentChannelID]) = 1
    )
    BEGIN
        THROW 51002, N'Cannot write records referencing a soft-deleted Conversation.', 1;
    END

    IF NOT EXISTS (SELECT 1 FROM deleted) RETURN;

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

    -- F1 (B1 + SF2): Binding a previously NULL TranscriptID requires the caller to own BOTH this NotetakerSession
    -- and the target Transcript.
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[TranscriptID] IS NULL
          AND i.[TranscriptID] IS NOT NULL
          AND (
              d.[OwnerUserID] IS NULL
              OR @callerUserId = N''
              OR LOWER(CONVERT(NVARCHAR(36), d.[OwnerUserID])) <> @callerUserId
              OR NOT EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[Transcript] t
                  WHERE t.[ID] = i.[TranscriptID]
                    AND LOWER(CONVERT(NVARCHAR(36), t.[OwnerUserID])) = @callerUserId
              )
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
            'UTC timestamp when this conversation was soft-deleted via MJ Core soft-delete (DeleteType = Soft). NULL for active conversations; non-NULL rows and their children are hidden from reads while retained intact for observability and restore.',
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
