-- =============================================================================
-- Sensitive Entity Database Role Grant Alignment (P4)
--
-- Aligns database-level table, view, and CRUD routine privileges for PUBLIC,
-- cdp_UI, cdp_Developer, and cdp_Integration across sensitive RLS-governed
-- entities and owner-only / system-only tables strictly with entity metadata
-- EntityPermission definitions on both SQL Server and PostgreSQL:
-- 1. Revokes direct base-table privileges from PUBLIC, cdp_Developer, and
--    cdp_Integration across all covered sensitive entities (and from cdp_UI on
--    system-only tables).
-- 2. Revokes view SELECT from PUBLIC, cdp_Developer, and cdp_Integration on
--    entities where Developer/Integration have no Read grant in metadata (and
--    from cdp_UI on system-only entities).
-- 3. Strips default PUBLIC EXECUTE on CRUD routines (important on PostgreSQL
--    where new functions grant EXECUTE to PUBLIC by default) and aligns
--    cdp_UI / cdp_Developer / cdp_Integration EXECUTE privileges strictly with
--    metadata CanCreate / CanUpdate / CanDelete flags.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. System-only entities (UI: none, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Notetaker Recording Shards
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerRecordingShard] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerRecordingShards] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerRecordingShards] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerRecordingShard] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerRecordingShard] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerRecordingShard] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerRecordingShard] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

-- MJ: User Connected Account Tokens
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountToken] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountTokens] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountToken] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

-- -----------------------------------------------------------------------------
-- 2. Owner-only / UI-scoped entities (UI: RCUD, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Conversations
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Conversation] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Conversation] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversations] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversations] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversation] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];

-- MJ: Conversation Details
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetail] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetail] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetails] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetails] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetails] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetail] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetail] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetail] TO [cdp_UI];

-- MJ: Conversation Detail Attachments
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailAttachment] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailAttachments] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailAttachment] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailAttachment] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailAttachment] TO [cdp_UI];

-- MJ: Conversation Detail Artifacts
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailArtifact] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailArtifacts] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailArtifact] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailArtifact] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailArtifact] TO [cdp_UI];

-- MJ: Conversation Artifacts
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationArtifact] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationArtifacts] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationArtifacts] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationArtifacts] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationArtifact] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationArtifact] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationArtifact] TO [cdp_UI];

-- MJ: Conversation Branches
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationBranch] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationBranch] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationBranches] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationBranches] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationBranches] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationBranch] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationBranch] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationBranch] TO [cdp_UI];

-- MJ: Transcripts
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Transcript] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Transcript] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscripts] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscripts] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscript] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscript] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscript] TO [cdp_UI];

-- MJ: Notetaker Templates
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerTemplate] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerTemplates] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerTemplates] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerTemplates] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerTemplate] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerTemplate] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerTemplate] TO [cdp_UI];

-- MJ: Notetaker Sessions
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSession] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSession] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessions] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessions] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSession] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSession] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSession] TO [cdp_UI];

-- MJ: Notetaker Session Participants
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSessionParticipant] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerSessionParticipants] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerSessionParticipant] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerSessionParticipant] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerSessionParticipant] TO [cdp_UI];

-- MJ: Notetaker Notes
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerNote] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerNote] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerNotes] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwNotetakerNotes] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwNotetakerNotes] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerNote] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerNote] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerNote] TO [cdp_UI];

-- MJ: User Connected Accounts
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccount] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccounts] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccount] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccount] TO [cdp_UI];

-- MJ: User Connected Account Bindings
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserConnectedAccountBindings] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserConnectedAccountBinding] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserConnectedAccountBinding] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserConnectedAccountBinding] TO [cdp_UI];

-- -----------------------------------------------------------------------------
-- 3. UI-scoped entities without Delete (UI: RCU-, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Conversation Detail Ratings
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailRating] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailRatings] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationDetailRatings] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationDetailRatings] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailRating] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationDetailRating] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationDetailRating] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationDetailRating] TO [cdp_UI];

-- MJ: Conversation Skills
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationSkill] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ConversationSkill] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationSkills] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwConversationSkills] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwConversationSkills] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationSkill] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversationSkill] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversationSkill] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateConversationSkill] TO [cdp_UI];

-- MJ: Comments
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Comment] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Comment] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwComments] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwComments] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteComment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] TO [cdp_UI];

-- MJ: Field Suggestions
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FieldSuggestion] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFieldSuggestion] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] TO [cdp_UI];

-- MJ: Transcription Runs
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptionRun] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscriptionRuns] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscriptionRuns] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscriptionRuns] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptionRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptionRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptionRun] TO [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptionRun] TO [cdp_UI];

-- -----------------------------------------------------------------------------
-- 4. UI-scoped entities with Read+Update only (UI: R-U-, Developer: none, Integration: none)
-- -----------------------------------------------------------------------------

-- MJ: Transcript Segments
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptSegment] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[TranscriptSegment] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscriptSegments] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTranscriptSegments] FROM [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwTranscriptSegments] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptSegment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptSegment] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTranscriptSegment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTranscriptSegment] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTranscriptSegment] TO [cdp_UI];

-- -----------------------------------------------------------------------------
-- 5. Sensitive run-telemetry entities (UI/Developer/Integration: RCU-, no Delete)
-- -----------------------------------------------------------------------------

-- MJ: AI Prompt Runs
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIPromptRun] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIPromptRun] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIPromptRuns] FROM PUBLIC;
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIPromptRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIPromptRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIPromptRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIPromptRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIPromptRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

-- MJ: AI Agent Runs
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRun] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRun] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentRuns] FROM PUBLIC;
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRun] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

-- MJ: AI Agent Run Steps
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRunStep] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AIAgentRunStep] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentRunSteps] FROM PUBLIC;
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentRunSteps] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRunStep] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRunStep] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentRunStep] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentRunStep] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

-- -----------------------------------------------------------------------------
-- 6. Agent Channel entities (UI: RCU-, Developer/Integration: RCUD)
-- -----------------------------------------------------------------------------

-- MJ: Agent Channels
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannel] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannel] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM PUBLIC;
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] TO [cdp_Developer], [cdp_Integration];

-- MJ: Agent Channel Participants
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannelParticipant] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[AgentChannelParticipant] FROM [cdp_Developer], [cdp_Integration];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM PUBLIC;
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_UI];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] TO [cdp_Developer], [cdp_Integration];

-- -----------------------------------------------------------------------------
-- 7. Adjacent catalog & subscription tables
-- -----------------------------------------------------------------------------

-- MJ: Notetaker Types (UI/Developer/Integration: Read only)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerType] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[NotetakerType] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerType] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerType] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerType] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteNotetakerType] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

-- MJ: Meeting Providers (UI/Integration: Read only; Developer: RCU-)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[MeetingProvider] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[MeetingProvider] FROM [cdp_Developer], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] FROM [cdp_UI], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] FROM [cdp_UI], [cdp_Integration];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProvider] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProvider] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProvider] TO [cdp_Developer];

-- MJ: Communication Subscriptions (UI: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CommunicationSubscription] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CommunicationSubscription] FROM [cdp_UI];
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM PUBLIC;
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCommunicationSubscriptions] FROM [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCommunicationSubscription] FROM [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCommunicationSubscription] FROM [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCommunicationSubscription] FROM [cdp_UI];
GO
