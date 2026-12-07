-- =============================================================================
-- Sensitive Entity Database Role Grant Alignment
--
-- Aligns database-level table, view, and CRUD routine privileges for PUBLIC,
-- cdp_UI, cdp_Developer, and cdp_Integration across sensitive RLS-governed
-- entities and owner-only / system-only tables strictly with entity metadata
-- EntityPermission definitions on both SQL Server and PostgreSQL:
-- 1. Revokes PUBLIC privileges on every covered base table, base view, and
--    CRUD routine (required on PostgreSQL where new functions grant EXECUTE
--    to PUBLIC by default).
-- 2. Revokes base-table privileges strictly where the corresponding metadata
--    flag (CanRead/CanCreate/CanUpdate/CanDelete) is false, preserving base-
--    table privileges needed by PostgreSQL SECURITY INVOKER views and CRUD
--    routines for roles that legitimately hold EntityPermission grants.
-- 3. Revokes write DML (INSERT/UPDATE/DELETE) on all covered views and aligns
--    base-view SELECT and CRUD routine EXECUTE grants for cdp_UI,
--    cdp_Developer, and cdp_Integration strictly with metadata flags.
-- 4. Guards every object block with OBJECT_ID existence checks (transpiled to
--    to_regclass / pg_proc regprocedure DO-EXCEPTION blocks on PostgreSQL).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. System-only entities (UI: none, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Notetaker Recording Shards
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerRecordingShard]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerRecordingShard] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerRecordingShards]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerRecordingShards] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerRecordingShards] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerRecordingShard]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerRecordingShard] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerRecordingShard]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerRecordingShard] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerRecordingShard]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerRecordingShard] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: User Connected Account Tokens
IF OBJECT_ID(N'[${flyway:defaultSchema}].[UserConnectedAccountToken]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountToken] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwUserConnectedAccountTokens]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateUserConnectedAccountToken]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Communication Subscriptions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[CommunicationSubscription]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CommunicationSubscription] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwCommunicationSubscriptions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateCommunicationSubscription]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateCommunicationSubscription]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteCommunicationSubscription]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 2. Owner-only / UI-scoped entities (UI: RCUD, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Conversations
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Conversation]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Conversation] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Conversation] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversations]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversations] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversations] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversation]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversation]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversation]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];
END;

-- MJ: Conversation Details
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationDetail]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetail] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetail] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationDetails]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetails] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetails] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetails] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetails] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationDetail]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationDetail]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationDetail]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] TO [cdp_UI];
END;

-- MJ: Conversation Detail Attachments
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationDetailAttachment]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailAttachment] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationDetailAttachments]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationDetailAttachment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationDetailAttachment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationDetailAttachment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] TO [cdp_UI];
END;

-- MJ: Conversation Detail Artifacts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationDetailArtifact]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailArtifact] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationDetailArtifacts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationDetailArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationDetailArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationDetailArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] TO [cdp_UI];
END;

-- MJ: Conversation Artifacts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationArtifact]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationArtifact] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationArtifacts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationArtifacts] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationArtifacts] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationArtifacts] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationArtifacts] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] TO [cdp_UI];
END;

-- MJ: Conversation Branches
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationBranch]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationBranch] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationBranch] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationBranches]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationBranches] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationBranches] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationBranches] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationBranches] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationBranch]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationBranch]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationBranch]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] TO [cdp_UI];
END;

-- MJ: Transcripts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Transcript]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Transcript] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Transcript] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwTranscripts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscripts] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscripts] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateTranscript]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateTranscript]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteTranscript]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] TO [cdp_UI];
END;

-- MJ: Notetaker Templates
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerTemplate]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerTemplate] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerTemplates]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerTemplates] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerTemplates] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerTemplates] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerTemplates] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerTemplate]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerTemplate]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerTemplate]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] TO [cdp_UI];
END;

-- MJ: Notetaker Sessions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerSession]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSession] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSession] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerSessions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessions] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerSession]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerSession]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerSession]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] TO [cdp_UI];
END;

-- MJ: Notetaker Session Participants
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerSessionParticipant]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSessionParticipant] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerSessionParticipants]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] TO [cdp_UI];
END;

-- MJ: Notetaker Notes
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerNote]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerNote] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerNote] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerNotes]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerNotes] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerNotes] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerNotes] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerNotes] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerNote]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerNote]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerNote]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] TO [cdp_UI];
END;

-- MJ: User Connected Accounts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[UserConnectedAccount]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccount] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwUserConnectedAccounts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateUserConnectedAccount]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateUserConnectedAccount]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteUserConnectedAccount]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];
END;

-- MJ: User Connected Account Bindings
IF OBJECT_ID(N'[${flyway:defaultSchema}].[UserConnectedAccountBinding]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwUserConnectedAccountBindings]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] TO [cdp_UI];
END;

-- MJ: AI Agent User Policy Communication Channels
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIAgentUserPolicyCommunicationChannel]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyCommunicationChannels] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyCommunicationChannel] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyCommunicationChannel] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyCommunicationChannel] TO [cdp_UI];
END;

-- MJ: User Work Surface Preferences
IF OBJECT_ID(N'[${flyway:defaultSchema}].[UserWorkSurfacePreference]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_UI];
END;

-- -----------------------------------------------------------------------------
-- 3. UI-scoped entities without Delete (UI: RCU-, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Conversation Detail Ratings
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationDetailRating]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailRating] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[ConversationDetailRating] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationDetailRatings]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailRatings] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailRatings] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationDetailRatings] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailRatings] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationDetailRating]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationDetailRating]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationDetailRating]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailRating] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailRating] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Conversation Skills
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ConversationSkill]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationSkill] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[ConversationSkill] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationSkill] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwConversationSkills]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationSkills] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationSkills] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwConversationSkills] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationSkills] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateConversationSkill]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateConversationSkill]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteConversationSkill]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationSkill] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationSkill] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Comments
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Comment]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Comment] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[Comment] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Comment] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwComments]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwComments] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteComment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Field Suggestions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[FieldSuggestion]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FieldSuggestion] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[FieldSuggestion] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwFieldSuggestions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteFieldSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Transcription Runs
IF OBJECT_ID(N'[${flyway:defaultSchema}].[TranscriptionRun]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptionRun] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[TranscriptionRun] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwTranscriptionRuns]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptionRuns] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptionRuns] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptionRuns] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscriptionRuns] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateTranscriptionRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateTranscriptionRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteTranscriptionRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptionRun] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptionRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: AI Agent User Policies
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIAgentUserPolicy]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentUserPolicy] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AIAgentUserPolicy] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIAgentUserPolicies]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIAgentUserPolicy]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: AI Agent Suggestions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIAgentSuggestion]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentSuggestion] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AIAgentSuggestion] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIAgentSuggestions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentSuggestions] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIAgentSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSuggestion] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIAgentSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSuggestion] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSuggestion] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIAgentSuggestion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 4. UI-scoped entities with partial DML (Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Transcript Segments
IF OBJECT_ID(N'[${flyway:defaultSchema}].[TranscriptSegment]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptSegment] FROM PUBLIC;
    REVOKE INSERT, DELETE ON [${flyway:defaultSchema}].[TranscriptSegment] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptSegment] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwTranscriptSegments]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptSegments] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptSegments] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwTranscriptSegments] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscriptSegments] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateTranscriptSegment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptSegment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptSegment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateTranscriptSegment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteTranscriptSegment]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptSegment] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptSegment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Work Activities
IF OBJECT_ID(N'[${flyway:defaultSchema}].[WorkActivity]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[WorkActivity] FROM PUBLIC;
    REVOKE INSERT ON [${flyway:defaultSchema}].[WorkActivity] FROM [cdp_UI];
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[WorkActivity] FROM [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwWorkActivities]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwWorkActivities] FROM PUBLIC;
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwWorkActivities] FROM [cdp_Developer], [cdp_Integration];
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwWorkActivities] FROM [cdp_UI];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwWorkActivities] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateWorkActivity]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateWorkActivity] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateWorkActivity]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWorkActivity] TO [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteWorkActivity]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] FROM [cdp_Developer], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteWorkActivity] TO [cdp_UI];
END;

-- -----------------------------------------------------------------------------
-- 5. Sensitive run-telemetry entities (UI/Developer/Integration: RCU-, no Delete)
-- -----------------------------------------------------------------------------

-- MJ: AI Prompt Runs
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIPromptRun]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIPromptRun] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AIPromptRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIPromptRuns]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIPromptRuns] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIPromptRuns] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIPromptRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIPromptRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIPromptRun] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIPromptRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIPromptRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIPromptRun] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIPromptRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIPromptRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: AI Agent Runs
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIAgentRun]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRun] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AIAgentRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIAgentRuns]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentRuns] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentRuns] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIAgentRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIAgentRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIAgentRun]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRun] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: AI Agent Run Steps
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AIAgentRunStep]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRunStep] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AIAgentRunStep] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAIAgentRunSteps]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentRunSteps] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAIAgentRunSteps] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRunSteps] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAIAgentRunStep]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRunStep] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRunStep] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAIAgentRunStep]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRunStep] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRunStep] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAIAgentRunStep]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 6. Agent Channel entities (UI: RCU-, Developer/Integration: RCUD)
-- -----------------------------------------------------------------------------

-- MJ: Agent Channels
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AgentChannel]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannel] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AgentChannel] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAgentChannels]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannels] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAgentChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAgentChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAgentChannel]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] TO [cdp_Developer], [cdp_Integration];
END;

-- MJ: Agent Channel Participants
IF OBJECT_ID(N'[${flyway:defaultSchema}].[AgentChannelParticipant]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannelParticipant] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[AgentChannelParticipant] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwAgentChannelParticipants]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateAgentChannelParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateAgentChannelParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteAgentChannelParticipant]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] TO [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 7. Adjacent catalog tables
-- -----------------------------------------------------------------------------

-- MJ: Notetaker Types
IF OBJECT_ID(N'[${flyway:defaultSchema}].[NotetakerType]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerType] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwNotetakerTypes]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerTypes] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwNotetakerTypes] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateNotetakerType]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerType] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateNotetakerType]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerType] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteNotetakerType]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerType] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Meeting Providers
IF OBJECT_ID(N'[${flyway:defaultSchema}].[MeetingProvider]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[MeetingProvider] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[MeetingProvider] FROM [cdp_UI], [cdp_Integration];
    REVOKE DELETE ON [${flyway:defaultSchema}].[MeetingProvider] FROM [cdp_Developer];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwMeetingProviders]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwMeetingProviders] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviders] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateMeetingProvider]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_UI], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateMeetingProvider]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_UI], [cdp_Integration];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteMeetingProvider]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

GO
