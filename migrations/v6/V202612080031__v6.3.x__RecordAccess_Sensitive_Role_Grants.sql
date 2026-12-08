-- =============================================================================
-- Slice 4: Sensitive Entity Database Role Grant Alignment (Core Record Access)
-- =============================================================================
-- Aligns database-level table, view, and CRUD routine privileges for PUBLIC,
-- cdp_UI, cdp_Developer, and cdp_Integration across:
--   A. The 11 newly covered Projects / Collections / Artifacts / Files entities:
--      - UI = RCUD, Dev/Int = RCUD: Projects, Collections, Collection Permissions,
--        Collection Artifacts, Artifacts, Artifact Permissions
--      - UI = RCU- (no Delete), Dev/Int = RCUD: Artifact Versions,
--        Artifact Version Attributes
--      - UI = R--- (read only), Dev/Int = RCUD: Files, File Entity Record Links,
--        Record Artifacts
--   B. Sensitive entities whose views/routines were regenerated in V202612080030
--      (re-asserting V202612070915 locks against CodeGen view/routine grants):
--      - UI = RCUD, Dev/Int = none: Conversations
--      - UI = RCU-, Dev/Int = none: Comments, Field Suggestions
--      - UI = RCU-, Dev/Int = RCUD: Agent Channels, Agent Channel Participants
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Full RCUD for UI / Developer / Integration (PUBLIC revoked)
-- -----------------------------------------------------------------------------

-- MJ: Projects
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Project]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Project] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwProjects]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwProjects] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwProjects] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateProject]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateProject]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteProject]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Collections
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Collection]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Collection] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwCollections]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollections] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollections] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwCollections] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateCollection]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollection] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCollection] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateCollection]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollection] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollection] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteCollection]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollection] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollection] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Collection Permissions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[CollectionPermission]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CollectionPermission] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwCollectionPermissions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollectionPermissions] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollectionPermissions] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwCollectionPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateCollectionPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateCollectionPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteCollectionPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Collection Artifacts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[CollectionArtifact]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[CollectionArtifact] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwCollectionArtifacts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateCollectionArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateCollectionArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteCollectionArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Artifacts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[Artifact]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[Artifact] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwArtifacts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifacts] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- MJ: Artifact Permissions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ArtifactPermission]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ArtifactPermission] FROM PUBLIC;
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwArtifactPermissions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactPermissions] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactPermissions] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifactPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateArtifactPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateArtifactPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteArtifactPermission]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactPermission] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactPermission] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 2. Partial UI (RCU-, no Delete), Full RCUD for Developer / Integration
-- -----------------------------------------------------------------------------

-- MJ: Artifact Versions
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ArtifactVersion]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ArtifactVersion] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[ArtifactVersion] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwArtifactVersions]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactVersions] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactVersions] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifactVersions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateArtifactVersion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactVersion] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactVersion] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateArtifactVersion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactVersion] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactVersion] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteArtifactVersion]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersion] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersion] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersion] TO [cdp_Developer], [cdp_Integration];
END;

-- MJ: Artifact Version Attributes
IF OBJECT_ID(N'[${flyway:defaultSchema}].[ArtifactVersionAttribute]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[ArtifactVersionAttribute] FROM PUBLIC;
    REVOKE DELETE ON [${flyway:defaultSchema}].[ArtifactVersionAttribute] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwArtifactVersionAttributes]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactVersionAttributes] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwArtifactVersionAttributes] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifactVersionAttributes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateArtifactVersionAttribute]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactVersionAttribute] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactVersionAttribute] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateArtifactVersionAttribute]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactVersionAttribute] FROM PUBLIC;
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactVersionAttribute] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteArtifactVersionAttribute]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersionAttribute] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersionAttribute] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactVersionAttribute] TO [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 3. Read-Only UI (R---), Full RCUD for Developer / Integration
-- -----------------------------------------------------------------------------

-- MJ: Files
IF OBJECT_ID(N'[${flyway:defaultSchema}].[File]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[File] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[File] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwFiles]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFiles] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFiles] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwFiles] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateFile]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFile] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFile] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFile] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateFile]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFile] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFile] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFile] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteFile]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFile] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFile] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteFile] TO [cdp_Developer], [cdp_Integration];
END;

-- MJ: File Entity Record Links
IF OBJECT_ID(N'[${flyway:defaultSchema}].[FileEntityRecordLink]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FileEntityRecordLink] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[FileEntityRecordLink] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwFileEntityRecordLinks]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateFileEntityRecordLink]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateFileEntityRecordLink]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteFileEntityRecordLink]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];
END;

-- MJ: Record Artifacts
IF OBJECT_ID(N'[${flyway:defaultSchema}].[RecordArtifact]', N'U') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordArtifact] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordArtifact] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[vwRecordArtifacts]', N'V') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM PUBLIC;
    REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
    GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spCreateRecordArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spUpdateRecordArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] TO [cdp_Developer], [cdp_Integration];
END;
IF OBJECT_ID(N'[${flyway:defaultSchema}].[spDeleteRecordArtifact]', N'P') IS NOT NULL -- mj-standards-allow: existence-guard
BEGIN
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM PUBLIC;
    REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM [cdp_UI];
    GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] TO [cdp_Developer], [cdp_Integration];
END;

-- -----------------------------------------------------------------------------
-- 4. Re-assert V202612070915 locks on V202612080030-regenerated entities
-- -----------------------------------------------------------------------------

-- MJ: Conversations (UI = RCUD, Dev/Int = none)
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

-- MJ: Comments (UI = RCU-, Dev/Int = none)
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

-- MJ: Field Suggestions (UI = RCU-, Dev/Int = none)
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

-- MJ: Agent Channels (UI = RCU-, Dev/Int = RCUD)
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

-- MJ: Agent Channel Participants (UI = RCU-, Dev/Int = RCUD)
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
GO
