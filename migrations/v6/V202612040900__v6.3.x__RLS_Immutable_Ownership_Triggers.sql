-- =============================================================================
-- Database-Layer Immutable Ownership & Parent-Key Triggers for Sensitive Entities
-- (Master Plan §4.3 / Wave 3 Follow-Up)
--
-- Enforces at the database layer that non-System, non-bypass UPDATE statements
-- (including direct raw SQL) cannot reassign ownership or re-parent rows across
-- sensitive entities, and that non-owner updates on field-anchored conversations
-- are restricted strictly to resolution/status fields.
--
-- Pure DDL triggers (no table/column/metadata changes; zero CodeGen drift).
-- =============================================================================

-- 1. Conversation: immutable UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID
--    plus non-owner field-anchored update restriction (resolution/status columns only).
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

    -- On field-anchored conversations, non-owners may only update resolution/status columns.
    DECLARE @callerUserId NVARCHAR(4000) = LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N''));
    DECLARE @rlsPolicyCount INT = (SELECT COUNT(*) FROM sys.security_policies WHERE LOWER(name) = N'sp_rls_conversation' AND is_enabled = 1);
    IF EXISTS (
        SELECT 1
        FROM inserted i
        INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE d.[AnchorType] = N'Field'
          AND (@callerUserId <> N'' OR @rlsPolicyCount > 0)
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

-- 2. ConversationDetail: immutable ConversationID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetail_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetail]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ConversationID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 3. ConversationBranch: immutable ConversationID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationBranch_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationBranch]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ConversationID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 4. ConversationArtifact: immutable ConversationID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([ConversationID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationID] <> d.[ConversationID] OR (i.[ConversationID] IS NULL AND d.[ConversationID] IS NOT NULL) OR (i.[ConversationID] IS NOT NULL AND d.[ConversationID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationID on ConversationArtifact cannot be modified.', 1;
    END
END
GO

-- 5. ConversationDetailAttachment: immutable ConversationDetailID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailAttachment_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailAttachment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([ConversationDetailID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationDetailID] <> d.[ConversationDetailID] OR (i.[ConversationDetailID] IS NULL AND d.[ConversationDetailID] IS NOT NULL) OR (i.[ConversationDetailID] IS NOT NULL AND d.[ConversationDetailID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationDetailID on ConversationDetailAttachment cannot be modified.', 1;
    END
END
GO

-- 6. ConversationDetailArtifact: immutable ConversationDetailID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailArtifact_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([ConversationDetailID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[ConversationDetailID] <> d.[ConversationDetailID] OR (i.[ConversationDetailID] IS NULL AND d.[ConversationDetailID] IS NOT NULL) OR (i.[ConversationDetailID] IS NOT NULL AND d.[ConversationDetailID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column ConversationDetailID on ConversationDetailArtifact cannot be modified.', 1;
    END
END
GO

-- 7. ConversationDetailRating: immutable ConversationDetailID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversationDetailRating_ImmutableOwnership]
ON [${flyway:defaultSchema}].[ConversationDetailRating]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([ConversationDetailID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 8. AIAgentRun: immutable UserID, and ConversationID once set
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIAgentRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([UserID]) OR UPDATE([ConversationID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
           OR (d.[ConversationID] IS NOT NULL AND (i.[ConversationID] IS NULL OR i.[ConversationID] <> d.[ConversationID]))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or parent columns on AIAgentRun cannot be modified.', 1;
    END
END
GO

-- 9. AIAgentRunStep: immutable AgentRunID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRunStep_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIAgentRunStep]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([AgentRunID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[AgentRunID] <> d.[AgentRunID] OR (i.[AgentRunID] IS NULL AND d.[AgentRunID] IS NOT NULL) OR (i.[AgentRunID] IS NOT NULL AND d.[AgentRunID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column AgentRunID on AIAgentRunStep cannot be modified.', 1;
    END
END
GO

-- 10. AIPromptRun: immutable UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIPromptRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AIPromptRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([UserID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[UserID] <> d.[UserID] OR (i.[UserID] IS NULL AND d.[UserID] IS NOT NULL) OR (i.[UserID] IS NOT NULL AND d.[UserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership column UserID on AIPromptRun cannot be modified.', 1;
    END
END
GO

-- 11. AgentChannelParticipant: immutable AgentChannelID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ImmutableOwnership]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([AgentChannelID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 12. Transcript: immutable OwnerUserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ImmutableOwnership]
ON [${flyway:defaultSchema}].[Transcript]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([OwnerUserID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[OwnerUserID] <> d.[OwnerUserID] OR (i.[OwnerUserID] IS NULL AND d.[OwnerUserID] IS NOT NULL) OR (i.[OwnerUserID] IS NOT NULL AND d.[OwnerUserID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable ownership column OwnerUserID on Transcript cannot be modified.', 1;
    END
END
GO

-- 13. TranscriptionRun: immutable TranscriptID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscriptionRun_ImmutableOwnership]
ON [${flyway:defaultSchema}].[TranscriptionRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([TranscriptID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[TranscriptID] <> d.[TranscriptID] OR (i.[TranscriptID] IS NULL AND d.[TranscriptID] IS NOT NULL) OR (i.[TranscriptID] IS NOT NULL AND d.[TranscriptID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column TranscriptID on TranscriptionRun cannot be modified.', 1;
    END
END
GO

-- 14. TranscriptSegment: immutable TranscriptID, TranscriptionRunID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscriptSegment_ImmutableOwnership]
ON [${flyway:defaultSchema}].[TranscriptSegment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([TranscriptID]) OR UPDATE([TranscriptionRunID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 15. NotetakerSession: immutable OwnerUserID, and TranscriptID once set
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSession_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerSession]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([OwnerUserID]) OR UPDATE([TranscriptID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[OwnerUserID] <> d.[OwnerUserID] OR (i.[OwnerUserID] IS NULL AND d.[OwnerUserID] IS NOT NULL) OR (i.[OwnerUserID] IS NOT NULL AND d.[OwnerUserID] IS NULL))
           OR (d.[TranscriptID] IS NOT NULL AND (i.[TranscriptID] IS NULL OR i.[TranscriptID] <> d.[TranscriptID]))
    )
    BEGIN
        THROW 51002, N'Immutable ownership or transcript binding on NotetakerSession cannot be modified.', 1;
    END
END
GO

-- 16. NotetakerSessionParticipant: immutable NotetakerSessionID, UserID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSessionParticipant_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerSessionParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT (UPDATE([NotetakerSessionID]) OR UPDATE([UserID])) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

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

-- 17. NotetakerRecordingShard: immutable NotetakerSessionID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerRecordingShard_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerRecordingShard]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([NotetakerSessionID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[NotetakerSessionID] <> d.[NotetakerSessionID] OR (i.[NotetakerSessionID] IS NULL AND d.[NotetakerSessionID] IS NOT NULL) OR (i.[NotetakerSessionID] IS NOT NULL AND d.[NotetakerSessionID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column NotetakerSessionID on NotetakerRecordingShard cannot be modified.', 1;
    END
END
GO

-- 18. NotetakerNote: immutable NotetakerSessionID
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerNote_ImmutableOwnership]
ON [${flyway:defaultSchema}].[NotetakerNote]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([NotetakerSessionID]) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;

    IF IS_MEMBER(N'mj_rls_bypass') = 1
       OR IS_MEMBER(N'db_owner') = 1
       OR CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
        RETURN;

    IF EXISTS (
        SELECT 1 FROM inserted i INNER JOIN deleted d ON i.[ID] = d.[ID]
        WHERE (i.[NotetakerSessionID] <> d.[NotetakerSessionID] OR (i.[NotetakerSessionID] IS NULL AND d.[NotetakerSessionID] IS NOT NULL) OR (i.[NotetakerSessionID] IS NOT NULL AND d.[NotetakerSessionID] IS NULL))
    )
    BEGIN
        THROW 51002, N'Immutable parent column NotetakerSessionID on NotetakerNote cannot be modified.', 1;
    END
END
GO
