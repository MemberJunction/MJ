-- =============================================================================
-- Slice 4: MJ Core Polymorphic RLS Cutover & Tier-1 Projection Triggers
-- =============================================================================
-- Plan: plans/mj-core-record-access-framework.md (Sections 6.2-6.5 / Slice 4)
--
-- Scope:
--   1. Persisted computed UUID columns + composite/filtered indexes + extended
--      properties on Conversation.LinkedRecordUUID, Artifact.DelegateRecordUUID,
--      RecordArtifact.RecordUUID, and FileEntityRecordLink.RecordUUID.
--   2. Denormalized nullable CollectionArtifact.ArtifactID column + backfill +
--      IX_CollectionArtifact_ArtifactID_CollectionID + mj_rls_trigger_exec sync
--      triggers (trgCollectionArtifact_SyncArtifactID &
--      trgArtifactVersion_SyncCollectionArtifactID).
--   3. Least-privilege SELECT grants for [mj_rls_trigger_exec] on source tables.
--   4. Tier-1 Core RecordAccessGrant & RecordHierarchyClosure triggers (plus
--      updates to ResourcePermission, ResourceType, and ArtifactPermission
--      triggers aligning with RecordAccessCoreSql.ts):
--        - Project (OwnerUserID / Everyone)
--        - Conversation (Owner + AgentChannelParticipant & ResourcePermission cascades)
--        - AgentChannelParticipant (Team -> Conversations)
--        - Artifact (Owner + ArtifactPermission cascade + Containment closure)
--        - Transcript (Owner + TranscriptParticipant & ResourcePermission cascades)
--        - NotetakerSession (Owner + NS/Transcript participants + RP + Artifact cascades)
--        - NotetakerSessionParticipant (Team -> NotetakerSession & Transcript)
--   5. Atomic backfill of Artifact [Containment] closure & Core grant sources +
--      Entity.RecordAccessModel / HasContainmentClosure flips.
-- =============================================================================

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- -----------------------------------------------------------------------------
-- 1. Persisted Computed UUID Columns & Indexes for Polymorphic Anchors / Links
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[Conversation]
    ADD [LinkedRecordUUID] AS (
        TRY_CONVERT(UNIQUEIDENTIFIER,
            CASE
                WHEN LEN(LTRIM(RTRIM([LinkedRecordID]))) = 39
                     AND LOWER(LEFT(LTRIM(RTRIM([LinkedRecordID])), 3)) = N'id|'
                    THEN SUBSTRING(LTRIM(RTRIM([LinkedRecordID])), 4, 36)
                WHEN LEN(LTRIM(RTRIM([LinkedRecordID]))) = 36
                    THEN LTRIM(RTRIM([LinkedRecordID]))
                ELSE NULL
            END
        )
    ) PERSISTED;
GO

CREATE NONCLUSTERED INDEX [IX_Conversation_LinkedEntityID_LinkedRecordUUID]
    ON [${flyway:defaultSchema}].[Conversation] ([LinkedEntityID], [LinkedRecordUUID])
    WHERE [LinkedEntityID] IS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[Artifact]
    ADD [DelegateRecordUUID] AS (
        TRY_CONVERT(UNIQUEIDENTIFIER,
            CASE
                WHEN LEN(LTRIM(RTRIM([DelegateRecordID]))) = 39
                     AND LOWER(LEFT(LTRIM(RTRIM([DelegateRecordID])), 3)) = N'id|'
                    THEN SUBSTRING(LTRIM(RTRIM([DelegateRecordID])), 4, 36)
                WHEN LEN(LTRIM(RTRIM([DelegateRecordID]))) = 36
                    THEN LTRIM(RTRIM([DelegateRecordID]))
                ELSE NULL
            END
        )
    ) PERSISTED;
GO

CREATE NONCLUSTERED INDEX [IX_Artifact_DelegateEntityID_DelegateRecordUUID]
    ON [${flyway:defaultSchema}].[Artifact] ([DelegateEntityID], [DelegateRecordUUID])
    WHERE [DelegateEntityID] IS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[RecordArtifact]
    ADD [RecordUUID] AS (
        TRY_CONVERT(UNIQUEIDENTIFIER,
            CASE
                WHEN LEN(LTRIM(RTRIM([RecordID]))) = 39
                     AND LOWER(LEFT(LTRIM(RTRIM([RecordID])), 3)) = N'id|'
                    THEN SUBSTRING(LTRIM(RTRIM([RecordID])), 4, 36)
                WHEN LEN(LTRIM(RTRIM([RecordID]))) = 36
                    THEN LTRIM(RTRIM([RecordID]))
                ELSE NULL
            END
        )
    ) PERSISTED;
GO

CREATE NONCLUSTERED INDEX [IX_RecordArtifact_EntityID_RecordUUID]
    ON [${flyway:defaultSchema}].[RecordArtifact] ([EntityID], [RecordUUID])
    INCLUDE ([ArtifactID]);
GO

ALTER TABLE [${flyway:defaultSchema}].[FileEntityRecordLink]
    ADD [RecordUUID] AS (
        TRY_CONVERT(UNIQUEIDENTIFIER,
            CASE
                WHEN LEN(LTRIM(RTRIM([RecordID]))) = 39
                     AND LOWER(LEFT(LTRIM(RTRIM([RecordID])), 3)) = N'id|'
                    THEN SUBSTRING(LTRIM(RTRIM([RecordID])), 4, 36)
                WHEN LEN(LTRIM(RTRIM([RecordID]))) = 36
                    THEN LTRIM(RTRIM([RecordID]))
                ELSE NULL
            END
        )
    ) PERSISTED;
GO

CREATE NONCLUSTERED INDEX [IX_FileEntityRecordLink_EntityID_RecordUUID]
    ON [${flyway:defaultSchema}].[FileEntityRecordLink] ([EntityID], [RecordUUID])
    INCLUDE ([FileID]);
GO

-- -----------------------------------------------------------------------------
-- 2. Denormalized CollectionArtifact.ArtifactID + Backfill + Covering Index
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[CollectionArtifact]
    ADD [ArtifactID] UNIQUEIDENTIFIER NULL;
GO

UPDATE ca
   SET ca.[ArtifactID] = av.[ArtifactID]
FROM [${flyway:defaultSchema}].[CollectionArtifact] AS ca
INNER JOIN [${flyway:defaultSchema}].[ArtifactVersion] AS av
    ON av.[ID] = ca.[ArtifactVersionID]
WHERE ca.[ArtifactID] IS NULL
   OR ca.[ArtifactID] <> av.[ArtifactID];
GO

CREATE NONCLUSTERED INDEX [IX_CollectionArtifact_ArtifactID_CollectionID]
    ON [${flyway:defaultSchema}].[CollectionArtifact] ([ArtifactID], [CollectionID])
    INCLUDE ([ArtifactVersionID]);
GO

-- -----------------------------------------------------------------------------
-- 2b. Column Extended Properties
-- -----------------------------------------------------------------------------
EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Persisted canonical UUID parsed from LinkedRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Conversation',
    @level2type = N'COLUMN', @level2name = N'LinkedRecordUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Persisted canonical UUID parsed from DelegateRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant and containment closure joins.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Artifact',
    @level2type = N'COLUMN', @level2name = N'DelegateRecordUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordArtifact',
    @level2type = N'COLUMN', @level2name = N'RecordUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'FileEntityRecordLink',
    @level2type = N'COLUMN', @level2name = N'RecordUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Denormalized parent Artifact.ID synchronized from ArtifactVersion.ArtifactID by database triggers to eliminate two-hop joins in Native RLS predicates on Artifact.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'CollectionArtifact',
    @level2type = N'COLUMN', @level2name = N'ArtifactID';
GO

-- -----------------------------------------------------------------------------
-- 3. Least-Privilege Trigger Role Grants
-- -----------------------------------------------------------------------------
GRANT SELECT ON [${flyway:defaultSchema}].[Project] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Conversation] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[AgentChannelParticipant] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Artifact] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Transcript] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[NotetakerSession] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[NotetakerSessionParticipant] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[ArtifactVersion] TO [mj_rls_trigger_exec];
GRANT SELECT, UPDATE ([ArtifactID]) ON [${flyway:defaultSchema}].[CollectionArtifact] TO [mj_rls_trigger_exec];
GO

-- -----------------------------------------------------------------------------
-- 4. CollectionArtifact.ArtifactID Denormalization Sync Triggers
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionArtifact_SyncArtifactID_ins]
ON [${flyway:defaultSchema}].[CollectionArtifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted)
        RETURN;

    UPDATE ca
       SET ca.[ArtifactID] = av.[ArtifactID]
    FROM [${flyway:defaultSchema}].[CollectionArtifact] AS ca
    INNER JOIN inserted AS i ON i.[ID] = ca.[ID]
    INNER JOIN [${flyway:defaultSchema}].[ArtifactVersion] AS av ON av.[ID] = i.[ArtifactVersionID]
    WHERE ca.[ArtifactID] IS NULL
       OR ca.[ArtifactID] <> av.[ArtifactID];
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionArtifact_SyncArtifactID_upd]
ON [${flyway:defaultSchema}].[CollectionArtifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted)
        RETURN;

    IF NOT UPDATE([ArtifactVersionID]) AND NOT UPDATE([ArtifactID])
        RETURN;

    UPDATE ca
       SET ca.[ArtifactID] = av.[ArtifactID]
    FROM [${flyway:defaultSchema}].[CollectionArtifact] AS ca
    INNER JOIN inserted AS i ON i.[ID] = ca.[ID]
    INNER JOIN [${flyway:defaultSchema}].[ArtifactVersion] AS av ON av.[ID] = i.[ArtifactVersionID]
    WHERE ca.[ArtifactID] IS NULL
       OR ca.[ArtifactID] <> av.[ArtifactID];
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifactVersion_SyncCollectionArtifactID]
ON [${flyway:defaultSchema}].[ArtifactVersion]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted)
       OR NOT UPDATE([ArtifactID])
        RETURN;

    UPDATE ca
       SET ca.[ArtifactID] = i.[ArtifactID]
    FROM [${flyway:defaultSchema}].[CollectionArtifact] AS ca
    INNER JOIN inserted AS i ON i.[ID] = ca.[ArtifactVersionID]
    INNER JOIN deleted AS d ON d.[ID] = i.[ID]
    WHERE i.[ArtifactID] <> d.[ArtifactID]
      AND (ca.[ArtifactID] IS NULL OR ca.[ArtifactID] <> i.[ArtifactID]);
END;
GO

-- -----------------------------------------------------------------------------
-- 5. Trigger: Project (OwnerUserID / Everyone) -> RecordAccessGrant
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgProject_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[Project]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, SourceKey)
    SELECT [ID], [OwnerUserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
        i.ID,
        i.SourceKey,
        CASE WHEN i.OwnerUserID IS NULL THEN N'Everyone' ELSE N'User' END,
        i.OwnerUserID,
        1,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NULL THEN 3 ELSE 0 END,
        0,
        1,
        N'Owner',
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
        i.SourceKey,
        NULL
    FROM @Ins AS i;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgProject_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[Project]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT UPDATE([OwnerUserID])
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, SourceKey)
    SELECT [ID], [OwnerUserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, OwnerUserID, SourceKey)
    SELECT [ID], [OwnerUserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE i.OwnerUserID <> d.OwnerUserID
           OR (i.OwnerUserID IS NULL AND d.OwnerUserID IS NOT NULL)
           OR (i.OwnerUserID IS NOT NULL AND d.OwnerUserID IS NULL)
    )
        RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'
      AND rag.[SourceKind] = N'Owner'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
        i.ID,
        i.SourceKey,
        CASE WHEN i.OwnerUserID IS NULL THEN N'Everyone' ELSE N'User' END,
        i.OwnerUserID,
        1,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NOT NULL THEN 1 ELSE 0 END,
        CASE WHEN i.OwnerUserID IS NULL THEN 3 ELSE 0 END,
        0,
        1,
        N'Owner',
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
        i.SourceKey,
        NULL
    FROM @Ins AS i;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgProject_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[Project]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS d ON rag.[SourceRecordKey] = d.SourceKey
    WHERE rag.[SourceEntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'
      AND rag.[SourceKind] = N'Owner';
END;
GO

-- -----------------------------------------------------------------------------
-- 6. Trigger: ResourcePermission & ResourceType -> RecordAccessGrant
--    Updated for Slice 4: Conversation live/non-channel/non-anchored guard,
--    Transcript & NotetakerSession Shared VisibilityScope guard + write clamp.
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
DROP TRIGGER [${flyway:defaultSchema}].[trgResourcePermission_ProjectRecordAccessGrant];
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgResourcePermission_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[ResourcePermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        ResourceTypeID UNIQUEIDENTIFIER NOT NULL,
        ResourceRecordID NVARCHAR(500) NULL,
        Type NVARCHAR(20) NULL,
        UserID UNIQUEIDENTIFIER NULL,
        RoleID UNIQUEIDENTIFIER NULL,
        PermissionLevel NVARCHAR(50) NULL,
        Status NVARCHAR(50) NULL,
        StartSharingAt DATETIMEOFFSET(7) NULL,
        EndSharingAt DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, ResourceTypeID, ResourceRecordID, Type, UserID, RoleID, PermissionLevel, Status, StartSharingAt, EndSharingAt, SourceKey)
    SELECT [ID], [ResourceTypeID], [ResourceRecordID], [Type], [UserID], [RoleID], [PermissionLevel], [Status], [StartSharingAt], [EndSharingAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission';

    DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        rt.[EntityID],
        parsed.RecUuid,
        CASE
            WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
            WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
            ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
        END,
        i.Type,
        CASE WHEN i.Type = N'User' THEN i.UserID ELSE i.RoleID END,
        1,
        CASE
            WHEN i.PermissionLevel IN (N'Edit', N'Owner')
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN i.PermissionLevel = N'Owner'
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN i.PermissionLevel = N'Owner'
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE WHEN i.Type = N'User' THEN 0 ELSE 1 END,
        0,
        1,
        N'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE',
        i.SourceKey,
        i.EndSharingAt
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
        ON rt.[ID] = i.ResourceTypeID
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.ResourceRecordID) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            LOWER(tk.TrimmedKey) AS NormKey,
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    WHERE i.Status = N'Approved'
      AND rt.[EntityID] IS NOT NULL
      AND i.PermissionLevel IN (N'View', N'Edit', N'Owner')
      AND i.ResourceRecordID IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND ((i.Type = N'User' AND i.UserID IS NOT NULL) OR (i.Type = N'Role' AND i.RoleID IS NOT NULL))
      AND (i.StartSharingAt IS NULL OR i.StartSharingAt <= @NowUtc)
      AND (
          rt.[EntityID] <> '13248F34-2837-EF11-86D4-6045BDEE16E6'
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Conversation] AS c
              WHERE c.[ID] = parsed.RecUuid
                AND c.[__mj_DeletedAt] IS NULL
                AND (c.[TypeID] IS NULL OR c.[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
                AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
          )
      )
      AND (
          @TrEntityId IS NULL
          OR rt.[EntityID] <> @TrEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Transcript] AS t
              WHERE t.[ID] = parsed.RecUuid
                AND t.[VisibilityScope] = N'Shared'
          )
      )
      AND (
          @NsEntityId IS NULL
          OR rt.[EntityID] <> @NsEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
              WHERE ns.[ID] = parsed.RecUuid
                AND ns.[VisibilityScope] = N'Shared'
          )
      );
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgResourcePermission_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[ResourcePermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        ResourceTypeID UNIQUEIDENTIFIER NOT NULL,
        ResourceRecordID NVARCHAR(500) NULL,
        Type NVARCHAR(20) NULL,
        UserID UNIQUEIDENTIFIER NULL,
        RoleID UNIQUEIDENTIFIER NULL,
        PermissionLevel NVARCHAR(50) NULL,
        Status NVARCHAR(50) NULL,
        StartSharingAt DATETIMEOFFSET(7) NULL,
        EndSharingAt DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @Ins (ID, ResourceTypeID, ResourceRecordID, Type, UserID, RoleID, PermissionLevel, Status, StartSharingAt, EndSharingAt, SourceKey)
    SELECT [ID], [ResourceTypeID], [ResourceRecordID], [Type], [UserID], [RoleID], [PermissionLevel], [Status], [StartSharingAt], [EndSharingAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        rt.[EntityID],
        parsed.RecUuid,
        CASE
            WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
            WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
            ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
        END,
        i.Type,
        CASE WHEN i.Type = N'User' THEN i.UserID ELSE i.RoleID END,
        1,
        CASE
            WHEN i.PermissionLevel IN (N'Edit', N'Owner')
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN i.PermissionLevel = N'Owner'
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN i.PermissionLevel = N'Owner'
                 AND (rt.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (rt.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE WHEN i.Type = N'User' THEN 0 ELSE 1 END,
        0,
        1,
        N'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE',
        i.SourceKey,
        i.EndSharingAt
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
        ON rt.[ID] = i.ResourceTypeID
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.ResourceRecordID) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            LOWER(tk.TrimmedKey) AS NormKey,
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    WHERE i.Status = N'Approved'
      AND rt.[EntityID] IS NOT NULL
      AND i.PermissionLevel IN (N'View', N'Edit', N'Owner')
      AND i.ResourceRecordID IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND ((i.Type = N'User' AND i.UserID IS NOT NULL) OR (i.Type = N'Role' AND i.RoleID IS NOT NULL))
      AND (i.StartSharingAt IS NULL OR i.StartSharingAt <= @NowUtc)
      AND (
          rt.[EntityID] <> '13248F34-2837-EF11-86D4-6045BDEE16E6'
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Conversation] AS c
              WHERE c.[ID] = parsed.RecUuid
                AND c.[__mj_DeletedAt] IS NULL
                AND (c.[TypeID] IS NULL OR c.[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
                AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
          )
      )
      AND (
          @TrEntityId IS NULL
          OR rt.[EntityID] <> @TrEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Transcript] AS t
              WHERE t.[ID] = parsed.RecUuid
                AND t.[VisibilityScope] = N'Shared'
          )
      )
      AND (
          @NsEntityId IS NULL
          OR rt.[EntityID] <> @NsEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
              WHERE ns.[ID] = parsed.RecUuid
                AND ns.[VisibilityScope] = N'Shared'
          )
      );
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgResourcePermission_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[ResourcePermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS d
        ON rag.[SourceRecordKey] = d.SourceKey
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission';
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgResourceType_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[ResourceType]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT UPDATE([EntityID])
        RETURN;

    IF NOT EXISTS (
        SELECT 1
        FROM inserted AS i
        INNER JOIN deleted AS d ON i.[ID] = d.[ID]
        WHERE i.[EntityID] <> d.[EntityID]
           OR (i.[EntityID] IS NULL AND d.[EntityID] IS NOT NULL)
           OR (i.[EntityID] IS NOT NULL AND d.[EntityID] IS NULL)
    )
        RETURN;

    DECLARE @AffectedRp TABLE (
        RpID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedRp (RpID, SourceKey)
    SELECT rp.[ID], LOWER(CONVERT(NVARCHAR(36), rp.[ID]))
    FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
    INNER JOIN inserted AS i ON i.[ID] = rp.[ResourceTypeID];

    IF NOT EXISTS (SELECT 1 FROM @AffectedRp)
        RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedRp AS a ON rag.[SourceRecordKey] = a.SourceKey
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission';

    DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        i.[EntityID],
        parsed.RecUuid,
        CASE
            WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
            WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
            ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
        END,
        rp.[Type],
        CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
        1,
        CASE
            WHEN rp.[PermissionLevel] IN (N'Edit', N'Owner')
                 AND (i.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (i.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN rp.[PermissionLevel] = N'Owner'
                 AND (i.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (i.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE
            WHEN rp.[PermissionLevel] = N'Owner'
                 AND (i.[EntityID] <> @TrEntityId OR @TrEntityId IS NULL)
                 AND (i.[EntityID] <> @NsEntityId OR @NsEntityId IS NULL)
                THEN 1
            ELSE 0
        END,
        CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
        0,
        1,
        N'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE',
        a.SourceKey,
        rp.[EndSharingAt]
    FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
    INNER JOIN @AffectedRp AS a ON a.RpID = rp.[ID]
    INNER JOIN inserted AS i ON i.[ID] = rp.[ResourceTypeID]
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            LOWER(tk.TrimmedKey) AS NormKey,
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    WHERE rp.[Status] = N'Approved'
      AND i.[EntityID] IS NOT NULL
      AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
      AND rp.[ResourceRecordID] IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
      AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
      AND (
          i.[EntityID] <> '13248F34-2837-EF11-86D4-6045BDEE16E6'
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Conversation] AS c
              WHERE c.[ID] = parsed.RecUuid
                AND c.[__mj_DeletedAt] IS NULL
                AND (c.[TypeID] IS NULL OR c.[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
                AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
          )
      )
      AND (
          @TrEntityId IS NULL
          OR i.[EntityID] <> @TrEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[Transcript] AS t
              WHERE t.[ID] = parsed.RecUuid
                AND t.[VisibilityScope] = N'Shared'
          )
      )
      AND (
          @NsEntityId IS NULL
          OR i.[EntityID] <> @NsEntityId
          OR EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
              WHERE ns.[ID] = parsed.RecUuid
                AND ns.[VisibilityScope] = N'Shared'
          )
      );
END;
GO

-- -----------------------------------------------------------------------------
-- 7. Trigger: Conversation -> RecordAccessGrant + AgentChannelParticipant & RP Cascade
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversation_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[Conversation]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        TypeID UNIQUEIDENTIFIER NULL,
        AnchorType NVARCHAR(100) NULL,
        LinkedEntityID UNIQUEIDENTIFIER NULL,
        LinkedRecordID NVARCHAR(500) NULL,
        [__mj_DeletedAt] DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID, [__mj_DeletedAt], SourceKey)
    SELECT [ID], [UserID], [TypeID], [AnchorType], [LinkedEntityID], [LinkedRecordID], [__mj_DeletedAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    -- 7a. ConversationOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ac ON rag.[SourceRecordKey] = ac.SourceKey
    WHERE rag.[SourceEntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.ID,
        i.SourceKey,
        N'User',
        i.UserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.[__mj_DeletedAt] IS NULL
      AND (i.AnchorType IS NULL OR i.LinkedEntityID IS NULL OR i.LinkedRecordID IS NULL)
      AND i.UserID IS NOT NULL;

    -- 7c. Refresh pre-existing ResourcePermission grants targeting newly inserted Conversations
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ac ON rag.[RecordUUID] = ac.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6';

    DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        rt.[EntityID],
        parsed.RecUuid,
        LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
        rp.[Type],
        CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
        1,
        CASE WHEN rp.[PermissionLevel] IN (N'Edit', N'Owner') THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
        CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
        0,
        1,
        N'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE',
        LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
        rp.[EndSharingAt]
    FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
    INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
        ON rt.[ID] = rp.[ResourceTypeID]
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    INNER JOIN @Ins AS c
        ON c.ID = parsed.RecUuid
    WHERE rt.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rp.[Status] = N'Approved'
      AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
      AND rp.[ResourceRecordID] IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
      AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
      AND c.[__mj_DeletedAt] IS NULL
      AND (c.TypeID IS NULL OR c.TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
      AND (c.AnchorType IS NULL OR c.LinkedEntityID IS NULL OR c.LinkedRecordID IS NULL);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversation_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[Conversation]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (
        UPDATE([UserID]) OR UPDATE([__mj_DeletedAt]) OR UPDATE([TypeID])
        OR UPDATE([AnchorType]) OR UPDATE([LinkedEntityID]) OR UPDATE([LinkedRecordID])
    )
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        TypeID UNIQUEIDENTIFIER NULL,
        AnchorType NVARCHAR(100) NULL,
        LinkedEntityID UNIQUEIDENTIFIER NULL,
        LinkedRecordID NVARCHAR(500) NULL,
        [__mj_DeletedAt] DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        TypeID UNIQUEIDENTIFIER NULL,
        AnchorType NVARCHAR(100) NULL,
        LinkedEntityID UNIQUEIDENTIFIER NULL,
        LinkedRecordID NVARCHAR(500) NULL,
        [__mj_DeletedAt] DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID, [__mj_DeletedAt], SourceKey)
    SELECT [ID], [UserID], [TypeID], [AnchorType], [LinkedEntityID], [LinkedRecordID], [__mj_DeletedAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, UserID, TypeID, AnchorType, LinkedEntityID, LinkedRecordID, [__mj_DeletedAt], SourceKey)
    SELECT [ID], [UserID], [TypeID], [AnchorType], [LinkedEntityID], [LinkedRecordID], [__mj_DeletedAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE (i.UserID <> d.UserID OR (i.UserID IS NULL AND d.UserID IS NOT NULL) OR (i.UserID IS NOT NULL AND d.UserID IS NULL))
           OR (i.[__mj_DeletedAt] <> d.[__mj_DeletedAt] OR (i.[__mj_DeletedAt] IS NULL AND d.[__mj_DeletedAt] IS NOT NULL) OR (i.[__mj_DeletedAt] IS NOT NULL AND d.[__mj_DeletedAt] IS NULL))
           OR (i.TypeID <> d.TypeID OR (i.TypeID IS NULL AND d.TypeID IS NOT NULL) OR (i.TypeID IS NOT NULL AND d.TypeID IS NULL))
           OR (i.AnchorType <> d.AnchorType OR (i.AnchorType IS NULL AND d.AnchorType IS NOT NULL) OR (i.AnchorType IS NOT NULL AND d.AnchorType IS NULL))
           OR (i.LinkedEntityID <> d.LinkedEntityID OR (i.LinkedEntityID IS NULL AND d.LinkedEntityID IS NOT NULL) OR (i.LinkedEntityID IS NOT NULL AND d.LinkedEntityID IS NULL))
           OR (i.LinkedRecordID <> d.LinkedRecordID OR (i.LinkedRecordID IS NULL AND d.LinkedRecordID IS NOT NULL) OR (i.LinkedRecordID IS NOT NULL AND d.LinkedRecordID IS NULL))
    )
        RETURN;

    DECLARE @AffectedConv TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedConv (ID, SourceKey)
    SELECT src.ID, src.SourceKey FROM @Del AS src
    UNION
    SELECT src.ID, src.SourceKey FROM @Ins AS src;

    -- 7a. ConversationOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedConv AS ac ON rag.[SourceRecordKey] = ac.SourceKey
    WHERE rag.[SourceEntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.ID,
        i.SourceKey,
        N'User',
        i.UserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.[__mj_DeletedAt] IS NULL
      AND (i.AnchorType IS NULL OR i.LinkedEntityID IS NULL OR i.LinkedRecordID IS NULL)
      AND i.UserID IS NOT NULL;

    -- 7b. Refresh AgentChannelParticipant Team grants when Conversation state changes
    DECLARE @AffectedAcp TABLE (
        AcpID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedAcp (AcpID, SourceKey)
    SELECT acp.[ID], LOWER(CONVERT(NVARCHAR(36), acp.[ID]))
    FROM [${flyway:defaultSchema}].[AgentChannelParticipant] AS acp
    INNER JOIN @AffectedConv AS ac ON ac.ID = acp.[AgentChannelID];

    IF EXISTS (SELECT 1 FROM @AffectedAcp)
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @AffectedAcp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
        WHERE rag.[SourceEntityID] = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'
          AND rag.[SourceKind] = N'Team';

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            '13248F34-2837-EF11-86D4-6045BDEE16E6',
            acp.[AgentChannelID],
            LOWER(CONVERT(NVARCHAR(36), acp.[AgentChannelID])),
            N'User',
            acp.[UserID],
            1,
            1,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            'D4B4E749-81D8-4341-AE73-19B866CC20E6',
            ap.SourceKey,
            NULL
        FROM [${flyway:defaultSchema}].[AgentChannelParticipant] AS acp
        INNER JOIN @AffectedAcp AS ap ON ap.AcpID = acp.[ID]
        INNER JOIN @Ins AS c ON c.ID = acp.[AgentChannelID]
        WHERE c.[__mj_DeletedAt] IS NULL
          AND c.TypeID = '09E7A069-DB29-4329-BB29-4DF8CB998D94'
          AND (c.AnchorType IS NULL OR c.LinkedEntityID IS NULL OR c.LinkedRecordID IS NULL)
          AND acp.[UserID] IS NOT NULL;
    END;

    -- 7c. Refresh ResourcePermission grants targeting affected Conversations
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedConv AS ac ON rag.[RecordUUID] = ac.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6';

    DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        rt.[EntityID],
        parsed.RecUuid,
        LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
        rp.[Type],
        CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
        1,
        CASE WHEN rp.[PermissionLevel] IN (N'Edit', N'Owner') THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
        CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
        0,
        1,
        N'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE',
        LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
        rp.[EndSharingAt]
    FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
    INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
        ON rt.[ID] = rp.[ResourceTypeID]
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    INNER JOIN @Ins AS c
        ON c.ID = parsed.RecUuid
    WHERE rt.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rp.[Status] = N'Approved'
      AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
      AND rp.[ResourceRecordID] IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
      AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
      AND c.[__mj_DeletedAt] IS NULL
      AND (c.TypeID IS NULL OR c.TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
      AND (c.AnchorType IS NULL OR c.LinkedEntityID IS NULL OR c.LinkedRecordID IS NULL);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConversation_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[Conversation]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Del (ID, SourceKey)
    SELECT [ID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ac ON rag.[SourceRecordKey] = ac.SourceKey
    WHERE rag.[SourceEntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] = N'Owner';

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ac ON rag.[RecordUUID] = ac.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6';
END;
GO

-- -----------------------------------------------------------------------------
-- 8. Trigger: AgentChannelParticipant -> RecordAccessGrant
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        AgentChannelID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, AgentChannelID, UserID, SourceKey)
    SELECT [ID], [AgentChannelID], [UserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'
      AND rag.[SourceKind] = N'Team';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.AgentChannelID,
        LOWER(CONVERT(NVARCHAR(36), i.AgentChannelID)),
        N'User',
        i.UserID,
        1,
        1,
        0,
        0,
        1,
        0,
        1,
        N'Team',
        'D4B4E749-81D8-4341-AE73-19B866CC20E6',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[Conversation] AS c
        ON c.[ID] = i.AgentChannelID
    WHERE c.[__mj_DeletedAt] IS NULL
      AND c.[TypeID] = '09E7A069-DB29-4329-BB29-4DF8CB998D94'
      AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
      AND i.UserID IS NOT NULL;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([AgentChannelID]) OR UPDATE([UserID]))
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        AgentChannelID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        AgentChannelID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, AgentChannelID, UserID, SourceKey)
    SELECT [ID], [AgentChannelID], [UserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, AgentChannelID, UserID, SourceKey)
    SELECT [ID], [AgentChannelID], [UserID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE i.AgentChannelID <> d.AgentChannelID
           OR (i.UserID <> d.UserID OR (i.UserID IS NULL AND d.UserID IS NOT NULL) OR (i.UserID IS NOT NULL AND d.UserID IS NULL))
    )
        RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'
      AND rag.[SourceKind] = N'Team'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6',
        i.AgentChannelID,
        LOWER(CONVERT(NVARCHAR(36), i.AgentChannelID)),
        N'User',
        i.UserID,
        1,
        1,
        0,
        0,
        1,
        0,
        1,
        N'Team',
        'D4B4E749-81D8-4341-AE73-19B866CC20E6',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[Conversation] AS c
        ON c.[ID] = i.AgentChannelID
    WHERE c.[__mj_DeletedAt] IS NULL
      AND c.[TypeID] = '09E7A069-DB29-4329-BB29-4DF8CB998D94'
      AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
      AND i.UserID IS NOT NULL;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAgentChannelParticipant_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS d ON rag.[SourceRecordKey] = d.SourceKey
    WHERE rag.[SourceEntityID] = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'
      AND rag.[SourceKind] = N'Team';
END;
GO

-- -----------------------------------------------------------------------------
-- 9. Updated Trigger: ArtifactPermission -> RecordAccessGrant
--    Clamps writes on delegated artifacts & gates on Shared NotetakerSession.
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
DROP TRIGGER [${flyway:defaultSchema}].[trgArtifactPermission_ProjectRecordAccessGrant];
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifactPermission_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[ArtifactPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        ArtifactID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NOT NULL,
        CanRead BIT NOT NULL,
        CanEdit BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, ArtifactID, UserID, CanRead, CanEdit, CanDelete, CanShare, SourceKey)
    SELECT [ID], [ArtifactID], [UserID], [CanRead], [CanEdit], [CanDelete], [CanShare], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
      AND rag.[SourceKind] = N'ArtifactPermission';

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.ArtifactID,
        LOWER(CONVERT(NVARCHAR(36), i.ArtifactID)),
        N'User',
        i.UserID,
        1,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanEdit END,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanDelete END,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanShare END,
        0,
        0,
        1,
        N'ArtifactPermission',
        '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[Artifact] AS a
        ON a.[ID] = i.ArtifactID
    WHERE (i.CanRead = 1 OR i.CanEdit = 1 OR i.CanDelete = 1 OR i.CanShare = 1)
      AND (
          (a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL)
          OR (
              @NsEntityId IS NOT NULL
              AND a.[DelegateEntityID] = @NsEntityId
              AND EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
                  WHERE ns.[ID] = a.[DelegateRecordUUID]
                    AND ns.[VisibilityScope] = N'Shared'
              )
          )
      );
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifactPermission_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[ArtifactPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        ArtifactID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NOT NULL,
        CanRead BIT NOT NULL,
        CanEdit BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @Ins (ID, ArtifactID, UserID, CanRead, CanEdit, CanDelete, CanShare, SourceKey)
    SELECT [ID], [ArtifactID], [UserID], [CanRead], [CanEdit], [CanDelete], [CanShare], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
      AND rag.[SourceKind] = N'ArtifactPermission'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.ArtifactID,
        LOWER(CONVERT(NVARCHAR(36), i.ArtifactID)),
        N'User',
        i.UserID,
        1,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanEdit END,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanDelete END,
        CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE i.CanShare END,
        0,
        0,
        1,
        N'ArtifactPermission',
        '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    INNER JOIN [${flyway:defaultSchema}].[Artifact] AS a
        ON a.[ID] = i.ArtifactID
    WHERE (i.CanRead = 1 OR i.CanEdit = 1 OR i.CanDelete = 1 OR i.CanShare = 1)
      AND (
          (a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL)
          OR (
              @NsEntityId IS NOT NULL
              AND a.[DelegateEntityID] = @NsEntityId
              AND EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
                  WHERE ns.[ID] = a.[DelegateRecordUUID]
                    AND ns.[VisibilityScope] = N'Shared'
              )
          )
      );
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifactPermission_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[ArtifactPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS d ON rag.[SourceRecordKey] = d.SourceKey
    WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
      AND rag.[SourceKind] = N'ArtifactPermission';
END;
GO

-- -----------------------------------------------------------------------------
-- 10. Trigger: Artifact -> RecordAccessGrant (Owner + AP cascade)
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        DelegateEntityID UNIQUEIDENTIFIER NULL,
        DelegateRecordID NVARCHAR(500) NULL,
        DelegateRecordUUID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, UserID, DelegateEntityID, DelegateRecordID, DelegateRecordUUID, SourceKey)
    SELECT [ID], [UserID], [DelegateEntityID], [DelegateRecordID], [DelegateRecordUUID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS aa ON rag.[SourceRecordKey] = aa.SourceKey
    WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.ID,
        i.SourceKey,
        N'User',
        i.UserID,
        1,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        0,
        0,
        1,
        N'Owner',
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.UserID IS NOT NULL
      AND (
          (i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL)
          OR (
              @NsEntityId IS NOT NULL
              AND i.DelegateEntityID = @NsEntityId
              AND EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
                  WHERE ns.[ID] = i.DelegateRecordUUID
                    AND ns.[VisibilityScope] = N'Shared'
              )
          )
      );
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([UserID]) OR UPDATE([DelegateEntityID]) OR UPDATE([DelegateRecordID]))
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        DelegateEntityID UNIQUEIDENTIFIER NULL,
        DelegateRecordID NVARCHAR(500) NULL,
        DelegateRecordUUID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        UserID UNIQUEIDENTIFIER NULL,
        DelegateEntityID UNIQUEIDENTIFIER NULL,
        DelegateRecordID NVARCHAR(500) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, UserID, DelegateEntityID, DelegateRecordID, DelegateRecordUUID, SourceKey)
    SELECT [ID], [UserID], [DelegateEntityID], [DelegateRecordID], [DelegateRecordUUID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, UserID, DelegateEntityID, DelegateRecordID, SourceKey)
    SELECT [ID], [UserID], [DelegateEntityID], [DelegateRecordID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE (i.UserID <> d.UserID OR (i.UserID IS NULL AND d.UserID IS NOT NULL) OR (i.UserID IS NOT NULL AND d.UserID IS NULL))
           OR (i.DelegateEntityID <> d.DelegateEntityID OR (i.DelegateEntityID IS NULL AND d.DelegateEntityID IS NOT NULL) OR (i.DelegateEntityID IS NOT NULL AND d.DelegateEntityID IS NULL))
           OR (i.DelegateRecordID <> d.DelegateRecordID OR (i.DelegateRecordID IS NULL AND d.DelegateRecordID IS NOT NULL) OR (i.DelegateRecordID IS NOT NULL AND d.DelegateRecordID IS NULL))
    )
        RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    DECLARE @AffectedArt TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedArt (ID, SourceKey)
    SELECT src.ID, src.SourceKey FROM @Del AS src
    UNION
    SELECT src.ID, src.SourceKey FROM @Ins AS src;

    -- 10a. ArtifactOwner projection
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedArt AS aa ON rag.[SourceRecordKey] = aa.SourceKey
    WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.ID,
        i.SourceKey,
        N'User',
        i.UserID,
        1,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        CASE WHEN i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL THEN 1 ELSE 0 END,
        0,
        0,
        1,
        N'Owner',
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.UserID IS NOT NULL
      AND (
          (i.DelegateEntityID IS NULL OR i.DelegateRecordID IS NULL)
          OR (
              @NsEntityId IS NOT NULL
              AND i.DelegateEntityID = @NsEntityId
              AND EXISTS (
                  SELECT 1
                  FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
                  WHERE ns.[ID] = i.DelegateRecordUUID
                    AND ns.[VisibilityScope] = N'Shared'
              )
          )
      );

    -- 10b. Re-project ArtifactPermission grants if Delegate fields changed
    DECLARE @AffectedAp TABLE (
        ApID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedAp (ApID, SourceKey)
    SELECT ap.[ID], LOWER(CONVERT(NVARCHAR(36), ap.[ID]))
    FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
    INNER JOIN @AffectedArt AS aa ON aa.ID = ap.[ArtifactID];

    IF EXISTS (SELECT 1 FROM @AffectedAp)
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @AffectedAp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
        WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
          AND rag.[SourceKind] = N'ArtifactPermission';

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            ap.[ArtifactID],
            LOWER(CONVERT(NVARCHAR(36), ap.[ArtifactID])),
            N'User',
            ap.[UserID],
            1,
            CASE WHEN a.DelegateEntityID IS NOT NULL AND a.DelegateRecordID IS NOT NULL THEN 0 ELSE ap.[CanEdit] END,
            CASE WHEN a.DelegateEntityID IS NOT NULL AND a.DelegateRecordID IS NOT NULL THEN 0 ELSE ap.[CanDelete] END,
            CASE WHEN a.DelegateEntityID IS NOT NULL AND a.DelegateRecordID IS NOT NULL THEN 0 ELSE ap.[CanShare] END,
            0,
            0,
            1,
            N'ArtifactPermission',
            '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
            aap.SourceKey,
            NULL
        FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
        INNER JOIN @AffectedAp AS aap ON aap.ApID = ap.[ID]
        INNER JOIN @Ins AS a ON a.ID = ap.[ArtifactID]
        WHERE (ap.[CanRead] = 1 OR ap.[CanEdit] = 1 OR ap.[CanDelete] = 1 OR ap.[CanShare] = 1)
          AND (
              (a.DelegateEntityID IS NULL OR a.DelegateRecordID IS NULL)
              OR (
                  @NsEntityId IS NOT NULL
                  AND a.DelegateEntityID = @NsEntityId
                  AND EXISTS (
                      SELECT 1
                      FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
                      WHERE ns.[ID] = a.DelegateRecordUUID
                        AND ns.[VisibilityScope] = N'Shared'
                  )
              )
          );
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Del (ID, SourceKey)
    SELECT [ID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS aa ON rag.[SourceRecordKey] = aa.SourceKey
    WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
      AND rag.[SourceKind] = N'Owner';

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS aa ON rag.[RecordUUID] = aa.ID
    WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
      AND rag.[SourceKind] = N'ArtifactPermission'
      AND rag.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
END;
GO

-- -----------------------------------------------------------------------------
-- 11. Trigger: Artifact (self-anchored DelegateRecordUUID) -> RecordHierarchyClosure [Containment]
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_MaintainHierarchyClosure_ins]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        NewParentID UNIQUEIDENTIFIER NULL
    );

    INSERT INTO @Ins (ID, NewParentID)
    SELECT
        [ID],
        CASE WHEN [DelegateEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' THEN [DelegateRecordUUID] ELSE NULL END
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    IF EXISTS (SELECT 1 FROM @Ins WHERE ID = NewParentID)
        THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): a record cannot be its own ancestor.', 1;

    DECLARE @LockRes INT;
    EXEC @LockRes = sp_getapplock
        @Resource = N'MJ_RHC:F48D2341-8667-40BB-BCA8-87D7F80E16CD:Containment',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 30000;
    IF @LockRes < 0
        THROW 50002, N'Failed to acquire hierarchy closure lock for MJ: Artifacts (DelegateRecordUUID).', 1;

    INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
        ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        ins.ID,
        ins.ID,
        LOWER(CONVERT(NVARCHAR(36), ins.ID)),
        LOWER(CONVERT(NVARCHAR(36), ins.ID)),
        0,
        N'Containment'
    FROM @Ins AS ins
    WHERE NOT EXISTS (
        SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
        WHERE ex.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
          AND ex.[InheritanceScope] = N'Containment'
          AND ex.[AncestorKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
          AND ex.[DescendantKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
    );

    IF NOT EXISTS (SELECT 1 FROM @Ins WHERE NewParentID IS NOT NULL)
        RETURN;

    DECLARE @Reattach TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);
    INSERT INTO @Reattach (ChildID, NewParentID)
    SELECT ID, NewParentID FROM @Ins WHERE NewParentID IS NOT NULL;

    DECLARE @Wave TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);

    WHILE EXISTS (SELECT 1 FROM @Reattach)
    BEGIN
        DELETE FROM @Wave;

        INSERT INTO @Wave (ChildID, NewParentID)
        SELECT r.ChildID, r.NewParentID
        FROM @Reattach AS r
        WHERE NOT EXISTS (
            SELECT 1 FROM @Reattach AS r2 WHERE r2.ChildID = r.NewParentID
        );

        IF NOT EXISTS (SELECT 1 FROM @Wave)
            THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): cyclic parent chain.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
                ON ex.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND ex.[InheritanceScope] = N'Containment'
               AND ex.[AncestorUUID] = w.ChildID
               AND ex.[DescendantUUID] = w.NewParentID
        )
            THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): target parent is within subtree.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
                ON anc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND anc.[InheritanceScope] = N'Containment'
               AND anc.[DescendantUUID] = w.NewParentID
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
                ON dsc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND dsc.[InheritanceScope] = N'Containment'
               AND dsc.[AncestorUUID] = w.ChildID
            WHERE anc.[Depth] + 1 + dsc.[Depth] > 32
        )
            THROW 50001, N'Hierarchy maximum depth (32) exceeded in MJ: Artifacts (DelegateRecordUUID).', 1;

        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            anc.[AncestorUUID],
            dsc.[DescendantUUID],
            anc.[AncestorKey],
            dsc.[DescendantKey],
            MIN(anc.[Depth] + 1 + dsc.[Depth]),
            N'Containment'
        FROM @Wave AS w
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
            ON anc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
           AND anc.[InheritanceScope] = N'Containment'
           AND anc.[DescendantUUID] = w.NewParentID
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
            ON dsc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
           AND dsc.[InheritanceScope] = N'Containment'
           AND dsc.[AncestorUUID] = w.ChildID
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
              AND ex.[InheritanceScope] = N'Containment'
              AND ex.[AncestorKey] = anc.[AncestorKey]
              AND ex.[DescendantKey] = dsc.[DescendantKey]
        )
        GROUP BY anc.[AncestorUUID], dsc.[DescendantUUID], anc.[AncestorKey], dsc.[DescendantKey];

        DELETE r
        FROM @Reattach AS r
        INNER JOIN @Wave AS w ON w.ChildID = r.ChildID;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_MaintainHierarchyClosure_upd]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([DelegateEntityID]) OR UPDATE([DelegateRecordID]))
        RETURN;

    DECLARE @Ins TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);
    DECLARE @Del TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, OldParentID UNIQUEIDENTIFIER NULL);

    INSERT INTO @Ins (ID, NewParentID)
    SELECT
        [ID],
        CASE WHEN [DelegateEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' THEN [DelegateRecordUUID] ELSE NULL END
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, OldParentID)
    SELECT
        [ID],
        CASE WHEN [DelegateEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' THEN [DelegateRecordUUID] ELSE NULL END
    FROM deleted;

    IF EXISTS (SELECT 1 FROM @Ins WHERE ID = NewParentID)
        THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): a record cannot be its own ancestor.', 1;

    DECLARE @LockRes INT;
    EXEC @LockRes = sp_getapplock
        @Resource = N'MJ_RHC:F48D2341-8667-40BB-BCA8-87D7F80E16CD:Containment',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 30000;
    IF @LockRes < 0
        THROW 50002, N'Failed to acquire hierarchy closure lock for MJ: Artifacts (DelegateRecordUUID).', 1;

    DECLARE @MovedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);

    INSERT INTO @MovedIds (ID, NewParentID)
    SELECT i.ID, i.NewParentID
    FROM @Ins AS i
    INNER JOIN @Del AS d ON i.ID = d.ID
    WHERE i.NewParentID <> d.OldParentID
       OR (i.NewParentID IS NULL AND d.OldParentID IS NOT NULL)
       OR (i.NewParentID IS NOT NULL AND d.OldParentID IS NULL);

    IF NOT EXISTS (SELECT 1 FROM @MovedIds)
        RETURN;

    DELETE rhc
    FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    WHERE rhc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
      AND rhc.[InheritanceScope] = N'Containment'
      AND rhc.[Depth] > 0
      AND EXISTS (
          SELECT 1
          FROM @MovedIds AS m
          INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS up
              ON up.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
             AND up.[InheritanceScope] = N'Containment'
             AND up.[DescendantUUID] = m.ID
             AND up.[AncestorUUID] = rhc.[AncestorUUID]
             AND up.[Depth] > 0
          INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dn
              ON dn.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
             AND dn.[InheritanceScope] = N'Containment'
             AND dn.[AncestorUUID] = m.ID
             AND dn.[DescendantUUID] = rhc.[DescendantUUID]
      );

    DECLARE @Reattach TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);
    INSERT INTO @Reattach (ChildID, NewParentID)
    SELECT ID, NewParentID FROM @MovedIds WHERE NewParentID IS NOT NULL;

    DECLARE @Wave TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);

    WHILE EXISTS (SELECT 1 FROM @Reattach)
    BEGIN
        DELETE FROM @Wave;

        INSERT INTO @Wave (ChildID, NewParentID)
        SELECT r.ChildID, r.NewParentID
        FROM @Reattach AS r
        WHERE NOT EXISTS (
            SELECT 1 FROM @Reattach AS r2 WHERE r2.ChildID = r.NewParentID
        );

        IF NOT EXISTS (SELECT 1 FROM @Wave)
            THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): cyclic parent chain.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
                ON ex.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND ex.[InheritanceScope] = N'Containment'
               AND ex.[AncestorUUID] = w.ChildID
               AND ex.[DescendantUUID] = w.NewParentID
        )
            THROW 50001, N'Hierarchy cycle detected in MJ: Artifacts (DelegateRecordUUID): target parent is within subtree.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
                ON anc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND anc.[InheritanceScope] = N'Containment'
               AND anc.[DescendantUUID] = w.NewParentID
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
                ON dsc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
               AND dsc.[InheritanceScope] = N'Containment'
               AND dsc.[AncestorUUID] = w.ChildID
            WHERE anc.[Depth] + 1 + dsc.[Depth] > 32
        )
            THROW 50001, N'Hierarchy maximum depth (32) exceeded in MJ: Artifacts (DelegateRecordUUID).', 1;

        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            anc.[AncestorUUID],
            dsc.[DescendantUUID],
            anc.[AncestorKey],
            dsc.[DescendantKey],
            MIN(anc.[Depth] + 1 + dsc.[Depth]),
            N'Containment'
        FROM @Wave AS w
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
            ON anc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
           AND anc.[InheritanceScope] = N'Containment'
           AND anc.[DescendantUUID] = w.NewParentID
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
            ON dsc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
           AND dsc.[InheritanceScope] = N'Containment'
           AND dsc.[AncestorUUID] = w.ChildID
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
              AND ex.[InheritanceScope] = N'Containment'
              AND ex.[AncestorKey] = anc.[AncestorKey]
              AND ex.[DescendantKey] = dsc.[DescendantKey]
        )
        GROUP BY anc.[AncestorUUID], dsc.[DescendantUUID], anc.[AncestorKey], dsc.[DescendantKey];

        DELETE r
        FROM @Reattach AS r
        INNER JOIN @Wave AS w ON w.ChildID = r.ChildID;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifact_MaintainHierarchyClosure_del]
ON [${flyway:defaultSchema}].[Artifact]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    INSERT INTO @Del (ID)
    SELECT [ID] FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @LockRes INT;
    EXEC @LockRes = sp_getapplock
        @Resource = N'MJ_RHC:F48D2341-8667-40BB-BCA8-87D7F80E16CD:Containment',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 30000;
    IF @LockRes < 0
        THROW 50002, N'Failed to acquire hierarchy closure lock for MJ: Artifacts (DelegateRecordUUID).', 1;

    DELETE rhc
    FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    WHERE rhc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
      AND rhc.[InheritanceScope] = N'Containment'
      AND (
          EXISTS (SELECT 1 FROM @Del AS del WHERE del.ID = rhc.[AncestorUUID])
          OR EXISTS (SELECT 1 FROM @Del AS del WHERE del.ID = rhc.[DescendantUUID])
      );
END;
GO

-- -----------------------------------------------------------------------------
-- 12. Trigger: Transcript -> RecordAccessGrant (Owner + Participant & RP Cascades)
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[Transcript]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, VisibilityScope, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    IF @TrEntityId IS NULL RETURN;

    -- 12a. TranscriptOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS at ON rag.[SourceRecordKey] = at.SourceKey
    WHERE rag.[SourceEntityID] = @TrEntityId
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @TrEntityId,
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerUserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @TrEntityId,
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerUserID IS NOT NULL;

    -- 12c. ResourcePermission cascade targeting Transcript (if pre-existing soft RP rows exist)
    IF EXISTS (SELECT 1 FROM @Ins WHERE VisibilityScope = N'Shared')
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @Ins AS at ON rag.[RecordUUID] = at.ID
        WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
          AND rag.[SourceKind] = N'ResourcePermission'
          AND rag.[EntityID] = @TrEntityId;

        DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            rt.[EntityID],
            parsed.RecUuid,
            LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
            rp.[Type],
            CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
            1,
            0,
            0,
            0,
            CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
            0,
            1,
            N'ResourcePermission',
            '201852E1-4587-EF11-8473-6045BDF077EE',
            LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
            rp.[EndSharingAt]
        FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
        INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
            ON rt.[ID] = rp.[ResourceTypeID]
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
        ) AS tk
        CROSS APPLY (
            SELECT
                CASE
                    WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                    WHEN LEN(tk.TrimmedKey) = 36
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                    ELSE NULL
                END AS RecUuid
        ) AS parsed
        INNER JOIN @Ins AS t ON t.ID = parsed.RecUuid
        WHERE rt.[EntityID] = @TrEntityId
          AND rp.[Status] = N'Approved'
          AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
          AND rp.[ResourceRecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
          AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
          AND t.VisibilityScope = N'Shared';
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[Transcript]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([OwnerUserID]) OR UPDATE([VisibilityScope]))
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, VisibilityScope, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, OwnerUserID, VisibilityScope, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE (i.OwnerUserID <> d.OwnerUserID OR (i.OwnerUserID IS NULL AND d.OwnerUserID IS NOT NULL) OR (i.OwnerUserID IS NOT NULL AND d.OwnerUserID IS NULL))
           OR (i.VisibilityScope <> d.VisibilityScope OR (i.VisibilityScope IS NULL AND d.VisibilityScope IS NOT NULL) OR (i.VisibilityScope IS NOT NULL AND d.VisibilityScope IS NULL))
    )
        RETURN;

    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @TrEntityId IS NULL RETURN;

    DECLARE @AffectedTr TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedTr (ID, SourceKey)
    SELECT src.ID, src.SourceKey FROM @Del AS src
    UNION
    SELECT src.ID, src.SourceKey FROM @Ins AS src;

    -- 12a. TranscriptOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedTr AS at ON rag.[SourceRecordKey] = at.SourceKey
    WHERE rag.[SourceEntityID] = @TrEntityId
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @TrEntityId,
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerUserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @TrEntityId,
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerUserID IS NOT NULL;

    -- 12b. TranscriptParticipant Team grants
    IF @NspEntityId IS NOT NULL
    BEGIN
        DECLARE @AffectedNsp TABLE (
            NspID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedNsp (NspID, SourceKey)
        SELECT DISTINCT nsp.[ID], LOWER(CONVERT(NVARCHAR(36), nsp.[ID]))
        FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns ON ns.[ID] = nsp.[NotetakerSessionID]
        INNER JOIN @AffectedTr AS at ON at.ID = ns.[TranscriptID];

        IF EXISTS (SELECT 1 FROM @AffectedNsp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedNsp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = @NspEntityId
              AND rag.[SourceKind] = N'Team'
              AND rag.[EntityID] = @TrEntityId;

            INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
                ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
                 [CanRead], [CanUpdate], [CanDelete], [CanShare],
                 [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
                 [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
            SELECT
                @TrEntityId,
                ns.[TranscriptID],
                LOWER(CONVERT(NVARCHAR(36), ns.[TranscriptID])),
                N'User',
                nsp.[UserID],
                1,
                0,
                0,
                0,
                1,
                0,
                1,
                N'Team',
                @NspEntityId,
                ap.SourceKey,
                NULL
            FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
            INNER JOIN @AffectedNsp AS ap ON ap.NspID = nsp.[ID]
            INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns ON ns.[ID] = nsp.[NotetakerSessionID]
            INNER JOIN @Ins AS t ON t.ID = ns.[TranscriptID]
            WHERE ns.[TranscriptID] IS NOT NULL
              AND ns.[OwnerUserID] = t.OwnerUserID
              AND t.VisibilityScope IN (N'Participants', N'Shared')
              AND nsp.[CanRead] = 1
              AND nsp.[UserID] IS NOT NULL;
        END;
    END;

    -- 12c. ResourcePermission cascade targeting Transcript
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedTr AS at ON rag.[RecordUUID] = at.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = @TrEntityId;

    IF EXISTS (SELECT 1 FROM @Ins WHERE VisibilityScope = N'Shared')
    BEGIN
        DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            rt.[EntityID],
            parsed.RecUuid,
            LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
            rp.[Type],
            CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
            1,
            0,
            0,
            0,
            CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
            0,
            1,
            N'ResourcePermission',
            '201852E1-4587-EF11-8473-6045BDF077EE',
            LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
            rp.[EndSharingAt]
        FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
        INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
            ON rt.[ID] = rp.[ResourceTypeID]
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
        ) AS tk
        CROSS APPLY (
            SELECT
                CASE
                    WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                    WHEN LEN(tk.TrimmedKey) = 36
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                    ELSE NULL
                END AS RecUuid
        ) AS parsed
        INNER JOIN @Ins AS t ON t.ID = parsed.RecUuid
        WHERE rt.[EntityID] = @TrEntityId
          AND rp.[Status] = N'Approved'
          AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
          AND rp.[ResourceRecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
          AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
          AND t.VisibilityScope = N'Shared';
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgTranscript_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[Transcript]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Del (ID, SourceKey)
    SELECT [ID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @TrEntityId IS NULL RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS at ON rag.[SourceRecordKey] = at.SourceKey
    WHERE rag.[SourceEntityID] = @TrEntityId
      AND rag.[SourceKind] = N'Owner';

    IF @NspEntityId IS NOT NULL
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @Del AS at ON rag.[RecordUUID] = at.ID
        WHERE rag.[SourceEntityID] = @NspEntityId
          AND rag.[SourceKind] = N'Team'
          AND rag.[EntityID] = @TrEntityId;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS at ON rag.[RecordUUID] = at.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = @TrEntityId;
END;
GO

-- -----------------------------------------------------------------------------
-- 13. Trigger: NotetakerSession -> RecordAccessGrant (Owner + NS/Transcript/RP/Artifact Cascades)
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSession_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[NotetakerSession]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        TranscriptID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, VisibilityScope, TranscriptID, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], [TranscriptID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    IF @NsEntityId IS NULL RETURN;

    -- 13a. NotetakerSessionOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ans ON rag.[SourceRecordKey] = ans.SourceKey
    WHERE rag.[SourceEntityID] = @NsEntityId
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @NsEntityId,
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerUserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @NsEntityId,
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerUserID IS NOT NULL;

    -- 13c. ResourcePermission cascade targeting NotetakerSession
    IF EXISTS (SELECT 1 FROM @Ins WHERE VisibilityScope = N'Shared')
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @Ins AS ans ON rag.[RecordUUID] = ans.ID
        WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
          AND rag.[SourceKind] = N'ResourcePermission'
          AND rag.[EntityID] = @NsEntityId;

        DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            rt.[EntityID],
            parsed.RecUuid,
            LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
            rp.[Type],
            CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
            1,
            0,
            0,
            0,
            CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
            0,
            1,
            N'ResourcePermission',
            '201852E1-4587-EF11-8473-6045BDF077EE',
            LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
            rp.[EndSharingAt]
        FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
        INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
            ON rt.[ID] = rp.[ResourceTypeID]
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
        ) AS tk
        CROSS APPLY (
            SELECT
                CASE
                    WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                    WHEN LEN(tk.TrimmedKey) = 36
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                    ELSE NULL
                END AS RecUuid
        ) AS parsed
        INNER JOIN @Ins AS ns ON ns.ID = parsed.RecUuid
        WHERE rt.[EntityID] = @NsEntityId
          AND rp.[Status] = N'Approved'
          AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
          AND rp.[ResourceRecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
          AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
          AND ns.VisibilityScope = N'Shared';
    END;

    -- 13d. ArtifactOwner & ArtifactPermission cascades for pre-linked Artifacts delegated to affected sessions
    DECLARE @AffectedArt TABLE (
        ArtID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedArt (ArtID, SourceKey)
    SELECT a.[ID], LOWER(CONVERT(NVARCHAR(36), a.[ID]))
    FROM [${flyway:defaultSchema}].[Artifact] AS a
    INNER JOIN @Ins AS ans ON ans.ID = a.[DelegateRecordUUID]
    WHERE a.[DelegateEntityID] = @NsEntityId;

    IF EXISTS (SELECT 1 FROM @AffectedArt)
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @AffectedArt AS aa ON rag.[SourceRecordKey] = aa.SourceKey
        WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
          AND rag.[SourceKind] = N'Owner';

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            a.[ID],
            aa.SourceKey,
            N'User',
            a.[UserID],
            1,
            0,
            0,
            0,
            0,
            0,
            1,
            N'Owner',
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            aa.SourceKey,
            NULL
        FROM [${flyway:defaultSchema}].[Artifact] AS a
        INNER JOIN @AffectedArt AS aa ON aa.ArtID = a.[ID]
        INNER JOIN @Ins AS ns ON ns.ID = a.[DelegateRecordUUID]
        WHERE a.[DelegateEntityID] = @NsEntityId
          AND a.[UserID] IS NOT NULL
          AND ns.VisibilityScope = N'Shared';

        DECLARE @AffectedAp TABLE (
            ApID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedAp (ApID, SourceKey)
        SELECT ap.[ID], LOWER(CONVERT(NVARCHAR(36), ap.[ID]))
        FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
        INNER JOIN @AffectedArt AS aa ON aa.ArtID = ap.[ArtifactID];

        IF EXISTS (SELECT 1 FROM @AffectedAp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedAp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
              AND rag.[SourceKind] = N'ArtifactPermission';

            INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
                ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
                 [CanRead], [CanUpdate], [CanDelete], [CanShare],
                 [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
                 [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
            SELECT
                'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
                ap.[ArtifactID],
                LOWER(CONVERT(NVARCHAR(36), ap.[ArtifactID])),
                N'User',
                ap.[UserID],
                1,
                0,
                0,
                0,
                0,
                0,
                1,
                N'ArtifactPermission',
                '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
                aap.SourceKey,
                NULL
            FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
            INNER JOIN @AffectedAp AS aap ON aap.ApID = ap.[ID]
            INNER JOIN [${flyway:defaultSchema}].[Artifact] AS a ON a.[ID] = ap.[ArtifactID]
            INNER JOIN @Ins AS ns ON ns.ID = a.[DelegateRecordUUID]
            WHERE a.[DelegateEntityID] = @NsEntityId
              AND (ap.[CanRead] = 1 OR ap.[CanEdit] = 1 OR ap.[CanDelete] = 1 OR ap.[CanShare] = 1)
              AND ns.VisibilityScope = N'Shared';
        END;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSession_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[NotetakerSession]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([OwnerUserID]) OR UPDATE([VisibilityScope]) OR UPDATE([TranscriptID]))
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        TranscriptID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerUserID UNIQUEIDENTIFIER NULL,
        VisibilityScope NVARCHAR(50) NULL,
        TranscriptID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerUserID, VisibilityScope, TranscriptID, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], [TranscriptID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, OwnerUserID, VisibilityScope, TranscriptID, SourceKey)
    SELECT [ID], [OwnerUserID], [VisibilityScope], [TranscriptID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE (i.OwnerUserID <> d.OwnerUserID OR (i.OwnerUserID IS NULL AND d.OwnerUserID IS NOT NULL) OR (i.OwnerUserID IS NOT NULL AND d.OwnerUserID IS NULL))
           OR (i.VisibilityScope <> d.VisibilityScope OR (i.VisibilityScope IS NULL AND d.VisibilityScope IS NOT NULL) OR (i.VisibilityScope IS NOT NULL AND d.VisibilityScope IS NULL))
           OR (i.TranscriptID <> d.TranscriptID OR (i.TranscriptID IS NULL AND d.TranscriptID IS NOT NULL) OR (i.TranscriptID IS NOT NULL AND d.TranscriptID IS NULL))
    )
        RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @NsEntityId IS NULL RETURN;

    DECLARE @AffectedNs TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedNs (ID, SourceKey)
    SELECT src.ID, src.SourceKey FROM @Del AS src
    UNION
    SELECT src.ID, src.SourceKey FROM @Ins AS src;

    -- 13a. NotetakerSessionOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedNs AS ans ON rag.[SourceRecordKey] = ans.SourceKey
    WHERE rag.[SourceEntityID] = @NsEntityId
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @NsEntityId,
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerUserID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @NsEntityId,
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerUserID IS NOT NULL;

    -- 13b. NotetakerSessionParticipant & TranscriptParticipant Team grants
    IF @NspEntityId IS NOT NULL
    BEGIN
        DECLARE @AffectedNsp TABLE (
            NspID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedNsp (NspID, SourceKey)
        SELECT DISTINCT nsp.[ID], LOWER(CONVERT(NVARCHAR(36), nsp.[ID]))
        FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
        INNER JOIN @AffectedNs AS ans ON ans.ID = nsp.[NotetakerSessionID];

        IF EXISTS (SELECT 1 FROM @AffectedNsp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedNsp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = @NspEntityId
              AND rag.[SourceKind] = N'Team'
              AND (rag.[EntityID] = @NsEntityId OR (@TrEntityId IS NOT NULL AND rag.[EntityID] = @TrEntityId));

            -- NotetakerSessionParticipant -> NotetakerSession
            INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
                ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
                 [CanRead], [CanUpdate], [CanDelete], [CanShare],
                 [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
                 [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
            SELECT
                @NsEntityId,
                nsp.[NotetakerSessionID],
                LOWER(CONVERT(NVARCHAR(36), nsp.[NotetakerSessionID])),
                N'User',
                nsp.[UserID],
                1,
                0,
                0,
                0,
                1,
                0,
                1,
                N'Team',
                @NspEntityId,
                ap.SourceKey,
                NULL
            FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
            INNER JOIN @AffectedNsp AS ap ON ap.NspID = nsp.[ID]
            INNER JOIN @Ins AS ns ON ns.ID = nsp.[NotetakerSessionID]
            WHERE ns.VisibilityScope IN (N'Participants', N'Shared')
              AND nsp.[CanRead] = 1
              AND nsp.[UserID] IS NOT NULL;

            -- TranscriptParticipant -> Transcript
            IF @TrEntityId IS NOT NULL
            BEGIN
                INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
                    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
                     [CanRead], [CanUpdate], [CanDelete], [CanShare],
                     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
                     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
                SELECT
                    @TrEntityId,
                    ns.TranscriptID,
                    LOWER(CONVERT(NVARCHAR(36), ns.TranscriptID)),
                    N'User',
                    nsp.[UserID],
                    1,
                    0,
                    0,
                    0,
                    1,
                    0,
                    1,
                    N'Team',
                    @NspEntityId,
                    ap.SourceKey,
                    NULL
                FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
                INNER JOIN @AffectedNsp AS ap ON ap.NspID = nsp.[ID]
                INNER JOIN @Ins AS ns ON ns.ID = nsp.[NotetakerSessionID]
                INNER JOIN [${flyway:defaultSchema}].[Transcript] AS t ON t.[ID] = ns.TranscriptID
                WHERE ns.TranscriptID IS NOT NULL
                  AND ns.OwnerUserID = t.[OwnerUserID]
                  AND t.[VisibilityScope] IN (N'Participants', N'Shared')
                  AND nsp.[CanRead] = 1
                  AND nsp.[UserID] IS NOT NULL;
            END;
        END;
    END;

    -- 13c. ResourcePermission cascade targeting NotetakerSession
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedNs AS ans ON rag.[RecordUUID] = ans.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = @NsEntityId;

    IF EXISTS (SELECT 1 FROM @Ins WHERE VisibilityScope = N'Shared')
    BEGIN
        DECLARE @NowUtc DATETIMEOFFSET(7) = GETUTCDATE();

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            rt.[EntityID],
            parsed.RecUuid,
            LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid)),
            rp.[Type],
            CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
            1,
            0,
            0,
            0,
            CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
            0,
            1,
            N'ResourcePermission',
            '201852E1-4587-EF11-8473-6045BDF077EE',
            LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
            rp.[EndSharingAt]
        FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
        INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
            ON rt.[ID] = rp.[ResourceTypeID]
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
        ) AS tk
        CROSS APPLY (
            SELECT
                CASE
                    WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                    WHEN LEN(tk.TrimmedKey) = 36
                        THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                    ELSE NULL
                END AS RecUuid
        ) AS parsed
        INNER JOIN @Ins AS ns ON ns.ID = parsed.RecUuid
        WHERE rt.[EntityID] = @NsEntityId
          AND rp.[Status] = N'Approved'
          AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
          AND rp.[ResourceRecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
          AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc)
          AND ns.VisibilityScope = N'Shared';
    END;

    -- 13d. ArtifactOwner & ArtifactPermission cascades for Artifacts delegated to affected sessions
    DECLARE @AffectedArt TABLE (
        ArtID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedArt (ArtID, SourceKey)
    SELECT a.[ID], LOWER(CONVERT(NVARCHAR(36), a.[ID]))
    FROM [${flyway:defaultSchema}].[Artifact] AS a
    INNER JOIN @AffectedNs AS ans ON ans.ID = a.[DelegateRecordUUID]
    WHERE a.[DelegateEntityID] = @NsEntityId;

    IF EXISTS (SELECT 1 FROM @AffectedArt)
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @AffectedArt AS aa ON rag.[SourceRecordKey] = aa.SourceKey
        WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
          AND rag.[SourceKind] = N'Owner';

        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            a.[ID],
            aa.SourceKey,
            N'User',
            a.[UserID],
            1,
            0,
            0,
            0,
            0,
            0,
            1,
            N'Owner',
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            aa.SourceKey,
            NULL
        FROM [${flyway:defaultSchema}].[Artifact] AS a
        INNER JOIN @AffectedArt AS aa ON aa.ArtID = a.[ID]
        INNER JOIN @Ins AS ns ON ns.ID = a.[DelegateRecordUUID]
        WHERE a.[DelegateEntityID] = @NsEntityId
          AND a.[UserID] IS NOT NULL
          AND ns.VisibilityScope = N'Shared';

        DECLARE @AffectedAp TABLE (
            ApID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedAp (ApID, SourceKey)
        SELECT ap.[ID], LOWER(CONVERT(NVARCHAR(36), ap.[ID]))
        FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
        INNER JOIN @AffectedArt AS aa ON aa.ArtID = ap.[ArtifactID];

        IF EXISTS (SELECT 1 FROM @AffectedAp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedAp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
              AND rag.[SourceKind] = N'ArtifactPermission';

            INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
                ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
                 [CanRead], [CanUpdate], [CanDelete], [CanShare],
                 [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
                 [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
            SELECT
                'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
                ap.[ArtifactID],
                LOWER(CONVERT(NVARCHAR(36), ap.[ArtifactID])),
                N'User',
                ap.[UserID],
                1,
                0,
                0,
                0,
                0,
                0,
                1,
                N'ArtifactPermission',
                '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
                aap.SourceKey,
                NULL
            FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
            INNER JOIN @AffectedAp AS aap ON aap.ApID = ap.[ID]
            INNER JOIN [${flyway:defaultSchema}].[Artifact] AS a ON a.[ID] = ap.[ArtifactID]
            INNER JOIN @Ins AS ns ON ns.ID = a.[DelegateRecordUUID]
            WHERE a.[DelegateEntityID] = @NsEntityId
              AND (ap.[CanRead] = 1 OR ap.[CanEdit] = 1 OR ap.[CanDelete] = 1 OR ap.[CanShare] = 1)
              AND ns.VisibilityScope = N'Shared';
        END;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSession_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[NotetakerSession]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Del (ID, SourceKey)
    SELECT [ID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @NsEntityId IS NULL RETURN;

    -- 13a. NotetakerSessionOwner grants
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ans ON rag.[SourceRecordKey] = ans.SourceKey
    WHERE rag.[SourceEntityID] = @NsEntityId
      AND rag.[SourceKind] = N'Owner';

    -- 13b. NotetakerSessionParticipant & TranscriptParticipant Team grants
    IF @NspEntityId IS NOT NULL
    BEGIN
        DECLARE @AffectedNsp TABLE (
            NspID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedNsp (NspID, SourceKey)
        SELECT DISTINCT nsp.[ID], LOWER(CONVERT(NVARCHAR(36), nsp.[ID]))
        FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
        INNER JOIN @Del AS ans ON ans.ID = nsp.[NotetakerSessionID];

        IF EXISTS (SELECT 1 FROM @AffectedNsp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedNsp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = @NspEntityId
              AND rag.[SourceKind] = N'Team'
              AND (rag.[EntityID] = @NsEntityId OR (@TrEntityId IS NOT NULL AND rag.[EntityID] = @TrEntityId));
        END;
    END;

    -- 13c. ResourcePermission cascade targeting NotetakerSession
    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ans ON rag.[RecordUUID] = ans.ID
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission'
      AND rag.[EntityID] = @NsEntityId;

    -- 13d. ArtifactOwner & ArtifactPermission cascades for Artifacts delegated to deleted sessions
    DECLARE @AffectedArt TABLE (
        ArtID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @AffectedArt (ArtID, SourceKey)
    SELECT a.[ID], LOWER(CONVERT(NVARCHAR(36), a.[ID]))
    FROM [${flyway:defaultSchema}].[Artifact] AS a
    INNER JOIN @Del AS ans ON ans.ID = a.[DelegateRecordUUID]
    WHERE a.[DelegateEntityID] = @NsEntityId;

    IF EXISTS (SELECT 1 FROM @AffectedArt)
    BEGIN
        DELETE rag
        FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
        INNER JOIN @AffectedArt AS aa ON rag.[SourceRecordKey] = aa.SourceKey
        WHERE rag.[SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
          AND rag.[SourceKind] = N'Owner';

        DECLARE @AffectedAp TABLE (
            ApID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            SourceKey NVARCHAR(250) NOT NULL
        );

        INSERT INTO @AffectedAp (ApID, SourceKey)
        SELECT ap.[ID], LOWER(CONVERT(NVARCHAR(36), ap.[ID]))
        FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
        INNER JOIN @AffectedArt AS aa ON aa.ArtID = ap.[ArtifactID];

        IF EXISTS (SELECT 1 FROM @AffectedAp)
        BEGIN
            DELETE rag
            FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
            INNER JOIN @AffectedAp AS ap ON rag.[SourceRecordKey] = ap.SourceKey
            WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
              AND rag.[SourceKind] = N'ArtifactPermission';
        END;
    END;
END;
GO

-- -----------------------------------------------------------------------------
-- 14. Trigger: NotetakerSessionParticipant -> RecordAccessGrant (NS + Transcript)
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSessionParticipant_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[NotetakerSessionParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        NotetakerSessionID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        CanRead BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, NotetakerSessionID, UserID, CanRead, SourceKey)
    SELECT [ID], [NotetakerSessionID], [UserID], [CanRead], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @NspEntityId IS NULL RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = @NspEntityId
      AND rag.[SourceKind] = N'Team';

    IF @NsEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @NsEntityId,
            i.NotetakerSessionID,
            LOWER(CONVERT(NVARCHAR(36), i.NotetakerSessionID)),
            N'User',
            i.UserID,
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @NspEntityId,
            i.SourceKey,
            NULL
        FROM @Ins AS i
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = i.NotetakerSessionID
        WHERE ns.[VisibilityScope] IN (N'Participants', N'Shared')
          AND i.CanRead = 1
          AND i.UserID IS NOT NULL;
    END;

    IF @TrEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @TrEntityId,
            ns.[TranscriptID],
            LOWER(CONVERT(NVARCHAR(36), ns.[TranscriptID])),
            N'User',
            i.UserID,
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @NspEntityId,
            i.SourceKey,
            NULL
        FROM @Ins AS i
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = i.NotetakerSessionID
        INNER JOIN [${flyway:defaultSchema}].[Transcript] AS t
            ON t.[ID] = ns.[TranscriptID]
        WHERE ns.[TranscriptID] IS NOT NULL
          AND ns.[OwnerUserID] = t.[OwnerUserID]
          AND t.[VisibilityScope] IN (N'Participants', N'Shared')
          AND i.CanRead = 1
          AND i.UserID IS NOT NULL;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSessionParticipant_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[NotetakerSessionParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (UPDATE([NotetakerSessionID]) OR UPDATE([UserID]) OR UPDATE([CanRead]))
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        NotetakerSessionID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        CanRead BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        NotetakerSessionID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NULL,
        CanRead BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, NotetakerSessionID, UserID, CanRead, SourceKey)
    SELECT [ID], [NotetakerSessionID], [UserID], [CanRead], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, NotetakerSessionID, UserID, CanRead, SourceKey)
    SELECT [ID], [NotetakerSessionID], [UserID], [CanRead], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE i.NotetakerSessionID <> d.NotetakerSessionID
           OR (i.UserID <> d.UserID OR (i.UserID IS NULL AND d.UserID IS NOT NULL) OR (i.UserID IS NOT NULL AND d.UserID IS NULL))
           OR i.CanRead <> d.CanRead
    )
        RETURN;

    DECLARE @NsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
    DECLARE @TrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @NspEntityId IS NULL RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = @NspEntityId
      AND rag.[SourceKind] = N'Team'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    IF @NsEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @NsEntityId,
            i.NotetakerSessionID,
            LOWER(CONVERT(NVARCHAR(36), i.NotetakerSessionID)),
            N'User',
            i.UserID,
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @NspEntityId,
            i.SourceKey,
            NULL
        FROM @Ins AS i
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = i.NotetakerSessionID
        WHERE ns.[VisibilityScope] IN (N'Participants', N'Shared')
          AND i.CanRead = 1
          AND i.UserID IS NOT NULL;
    END;

    IF @TrEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @TrEntityId,
            ns.[TranscriptID],
            LOWER(CONVERT(NVARCHAR(36), ns.[TranscriptID])),
            N'User',
            i.UserID,
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @NspEntityId,
            i.SourceKey,
            NULL
        FROM @Ins AS i
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = i.NotetakerSessionID
        INNER JOIN [${flyway:defaultSchema}].[Transcript] AS t
            ON t.[ID] = ns.[TranscriptID]
        WHERE ns.[TranscriptID] IS NOT NULL
          AND ns.[OwnerUserID] = t.[OwnerUserID]
          AND t.[VisibilityScope] IN (N'Participants', N'Shared')
          AND i.CanRead = 1
          AND i.UserID IS NOT NULL;
    END;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerSessionParticipant_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[NotetakerSessionParticipant]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DECLARE @NspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
    IF @NspEntityId IS NULL RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = @NspEntityId
      AND rag.[SourceKind] = N'Team';
END;
GO

-- -----------------------------------------------------------------------------
-- 14b. Split Slice 2 combined triggers into per-event _ins/_upd/_del triggers
--      with single @Ins/@Del captures to match PG and eliminate plan cold-compiles
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
DROP TRIGGER [${flyway:defaultSchema}].[trgAccessControlRule_ProjectRecordAccessGrant];
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAccessControlRule_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[AccessControlRule]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        EntityID UNIQUEIDENTIFIER NOT NULL,
        RecordID NVARCHAR(750) NULL,
        GranteeType NVARCHAR(50) NOT NULL,
        GranteeID UNIQUEIDENTIFIER NULL,
        CanRead BIT NOT NULL,
        CanUpdate BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        ExpiresAt DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, EntityID, RecordID, GranteeType, GranteeID, CanRead, CanUpdate, CanDelete, CanShare, ExpiresAt, SourceKey)
    SELECT [ID], [EntityID], [RecordID], [GranteeType], [GranteeID], [CanRead], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'
      AND rag.[SourceKind] = N'AccessControlRule';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        i.EntityID,
        parsed.RecUuid,
        CASE
            WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
            WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
            ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
        END,
        i.GranteeType,
        CASE WHEN i.GranteeType IN (N'Everyone', N'Public') THEN NULL ELSE i.GranteeID END,
        i.CanRead,
        i.CanUpdate,
        i.CanDelete,
        i.CanShare,
        CASE
            WHEN i.GranteeType IN (N'Everyone', N'Public') THEN 3
            WHEN i.GranteeType = N'Role' THEN 1
            ELSE 0
        END,
        0,
        1,
        N'AccessControlRule',
        'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826',
        i.SourceKey,
        i.ExpiresAt
    FROM @Ins AS i
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.RecordID) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            LOWER(tk.TrimmedKey) AS NormKey,
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    WHERE (i.CanRead = 1 OR i.CanUpdate = 1 OR i.CanDelete = 1 OR i.CanShare = 1)
      AND i.RecordID IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND (i.GranteeType IN (N'Everyone', N'Public') OR i.GranteeID IS NOT NULL);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAccessControlRule_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[AccessControlRule]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (
        UPDATE([EntityID]) OR UPDATE([RecordID]) OR UPDATE([GranteeType]) OR UPDATE([GranteeID])
        OR UPDATE([CanRead]) OR UPDATE([CanUpdate]) OR UPDATE([CanDelete]) OR UPDATE([CanShare]) OR UPDATE([ExpiresAt])
    )
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        EntityID UNIQUEIDENTIFIER NOT NULL,
        RecordID NVARCHAR(750) NULL,
        GranteeType NVARCHAR(50) NOT NULL,
        GranteeID UNIQUEIDENTIFIER NULL,
        CanRead BIT NOT NULL,
        CanUpdate BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        ExpiresAt DATETIMEOFFSET(7) NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @Ins (ID, EntityID, RecordID, GranteeType, GranteeID, CanRead, CanUpdate, CanDelete, CanShare, ExpiresAt, SourceKey)
    SELECT [ID], [EntityID], [RecordID], [GranteeType], [GranteeID], [CanRead], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'
      AND rag.[SourceKind] = N'AccessControlRule'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        i.EntityID,
        parsed.RecUuid,
        CASE
            WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
            WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
            ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
        END,
        i.GranteeType,
        CASE WHEN i.GranteeType IN (N'Everyone', N'Public') THEN NULL ELSE i.GranteeID END,
        i.CanRead,
        i.CanUpdate,
        i.CanDelete,
        i.CanShare,
        CASE
            WHEN i.GranteeType IN (N'Everyone', N'Public') THEN 3
            WHEN i.GranteeType = N'Role' THEN 1
            ELSE 0
        END,
        0,
        1,
        N'AccessControlRule',
        'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826',
        i.SourceKey,
        i.ExpiresAt
    FROM @Ins AS i
    CROSS APPLY (
        SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.RecordID) AS TrimmedKey
    ) AS tk
    CROSS APPLY (
        SELECT
            LOWER(tk.TrimmedKey) AS NormKey,
            CASE
                WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
                WHEN LEN(tk.TrimmedKey) = 36
                    THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
                ELSE NULL
            END AS RecUuid
    ) AS parsed
    WHERE (i.CanRead = 1 OR i.CanUpdate = 1 OR i.CanDelete = 1 OR i.CanShare = 1)
      AND i.RecordID IS NOT NULL
      AND DATALENGTH(tk.TrimmedKey) > 0
      AND (i.GranteeType IN (N'Everyone', N'Public') OR i.GranteeID IS NOT NULL);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAccessControlRule_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[AccessControlRule]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'
      AND rag.[SourceKind] = N'AccessControlRule';
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
DROP TRIGGER [${flyway:defaultSchema}].[trgCollectionPermission_ProjectRecordAccessGrant];
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionPermission_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[CollectionPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        CollectionID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NOT NULL,
        CanRead BIT NOT NULL,
        CanEdit BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, CollectionID, UserID, CanRead, CanEdit, CanDelete, CanShare, SourceKey)
    SELECT [ID], [CollectionID], [UserID], [CanRead], [CanEdit], [CanDelete], [CanShare], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'
      AND rag.[SourceKind] = N'CollectionPermission';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.CollectionID,
        LOWER(CONVERT(NVARCHAR(36), i.CollectionID)),
        N'User',
        i.UserID,
        i.CanRead,
        i.CanEdit,
        i.CanDelete,
        i.CanShare,
        0,
        0,
        1,
        N'CollectionPermission',
        '55E5A944-6ECD-491D-A4E9-99E1453FEBDB',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE (i.CanRead = 1 OR i.CanEdit = 1 OR i.CanDelete = 1 OR i.CanShare = 1);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionPermission_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[CollectionPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT (
        UPDATE([CollectionID]) OR UPDATE([UserID])
        OR UPDATE([CanRead]) OR UPDATE([CanEdit]) OR UPDATE([CanDelete]) OR UPDATE([CanShare])
    )
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        CollectionID UNIQUEIDENTIFIER NOT NULL,
        UserID UNIQUEIDENTIFIER NOT NULL,
        CanRead BIT NOT NULL,
        CanEdit BIT NOT NULL,
        CanDelete BIT NOT NULL,
        CanShare BIT NOT NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @Ins (ID, CollectionID, UserID, CanRead, CanEdit, CanDelete, CanShare, SourceKey)
    SELECT [ID], [CollectionID], [UserID], [CanRead], [CanEdit], [CanDelete], [CanShare], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'
      AND rag.[SourceKind] = N'CollectionPermission'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.CollectionID,
        LOWER(CONVERT(NVARCHAR(36), i.CollectionID)),
        N'User',
        i.UserID,
        i.CanRead,
        i.CanEdit,
        i.CanDelete,
        i.CanShare,
        0,
        0,
        1,
        N'CollectionPermission',
        '55E5A944-6ECD-491D-A4E9-99E1453FEBDB',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE (i.CanRead = 1 OR i.CanEdit = 1 OR i.CanDelete = 1 OR i.CanShare = 1);
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionPermission_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[CollectionPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'
      AND rag.[SourceKind] = N'CollectionPermission';
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
DROP TRIGGER [${flyway:defaultSchema}].[trgCollection_ProjectRecordAccessGrant];
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollection_ProjectRecordAccessGrant_ins]
ON [${flyway:defaultSchema}].[Collection]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerID, SourceKey)
    SELECT [ID], [OwnerID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Ins AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
      AND rag.[SourceKind] = N'Owner';

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerID IS NOT NULL;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollection_ProjectRecordAccessGrant_upd]
ON [${flyway:defaultSchema}].[Collection]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT UPDATE([OwnerID])
        RETURN;

    DECLARE @Ins TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );
    DECLARE @Del TABLE (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        OwnerID UNIQUEIDENTIFIER NULL,
        SourceKey NVARCHAR(250) NOT NULL
    );

    INSERT INTO @Ins (ID, OwnerID, SourceKey)
    SELECT [ID], [OwnerID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM inserted;
    IF @@ROWCOUNT = 0 RETURN;

    INSERT INTO @Del (ID, OwnerID, SourceKey)
    SELECT [ID], [OwnerID], LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;

    IF NOT EXISTS (
        SELECT 1
        FROM @Ins AS i
        INNER JOIN @Del AS d ON i.ID = d.ID
        WHERE i.OwnerID <> d.OwnerID
           OR (i.OwnerID IS NULL AND d.OwnerID IS NOT NULL)
           OR (i.OwnerID IS NOT NULL AND d.OwnerID IS NULL)
    )
        RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    WHERE rag.[SourceEntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
      AND rag.[SourceKind] = N'Owner'
      AND (
          EXISTS (SELECT 1 FROM @Del AS d WHERE d.SourceKey = rag.[SourceRecordKey])
          OR EXISTS (SELECT 1 FROM @Ins AS i WHERE i.SourceKey = rag.[SourceRecordKey])
      );

    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.ID,
        i.SourceKey,
        N'User',
        i.OwnerID,
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
        i.SourceKey,
        NULL
    FROM @Ins AS i
    WHERE i.OwnerID IS NOT NULL;
END;
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollection_ProjectRecordAccessGrant_del]
ON [${flyway:defaultSchema}].[Collection]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER DELETE
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @Del TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);
    INSERT INTO @Del (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), [ID]))
    FROM deleted;
    IF @@ROWCOUNT = 0 RETURN;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @Del AS ak ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
      AND rag.[SourceKind] = N'Owner';
END;
GO

-- -----------------------------------------------------------------------------
-- 15. Atomic Backfill of Artifact Closure & Core Grant Sources + Model Flips
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- 15a. Reconcile MJ: Artifacts [Containment] closure
DECLARE @ArtWalk TABLE (
    AncestorUUID   UNIQUEIDENTIFIER NOT NULL,
    DescendantUUID UNIQUEIDENTIFIER NOT NULL,
    Depth          INT NOT NULL,
    IsCycle        BIT NOT NULL
);

;WITH ArtWalk AS (
    SELECT
        a.[ID] AS AncestorUUID,
        a.[ID] AS DescendantUUID,
        0 AS Depth,
        CASE
            WHEN a.[DelegateEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
                 AND a.[DelegateRecordUUID] = a.[ID]
                THEN 1
            ELSE 0
        END AS IsCycle
    FROM [${flyway:defaultSchema}].[Artifact] AS a
    UNION ALL
    SELECT
        w.AncestorUUID,
        c.[ID] AS DescendantUUID,
        w.Depth + 1,
        CASE WHEN c.[ID] = w.AncestorUUID THEN 1 ELSE 0 END AS IsCycle
    FROM ArtWalk AS w
    INNER JOIN [${flyway:defaultSchema}].[Artifact] AS c
        ON c.[DelegateEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
       AND c.[DelegateRecordUUID] IS NOT NULL
       AND c.[DelegateRecordUUID] = w.DescendantUUID
    WHERE w.Depth < 33 AND w.IsCycle = 0
)
INSERT INTO @ArtWalk (AncestorUUID, DescendantUUID, Depth, IsCycle)
SELECT AncestorUUID, DescendantUUID, Depth, IsCycle
FROM ArtWalk
OPTION (MAXRECURSION 100);

IF EXISTS (SELECT 1 FROM @ArtWalk WHERE IsCycle = 1 OR Depth > 32)
    THROW 50001, N'Hierarchy integrity violation in MJ: Artifacts (DelegateRecordUUID) backfill: cycle or depth > 32 detected.', 1;

DELETE rhc
FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
WHERE rhc.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
  AND rhc.[InheritanceScope] = N'Containment';

INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
    ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
SELECT
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
    w.AncestorUUID,
    w.DescendantUUID,
    LOWER(CONVERT(NVARCHAR(36), w.AncestorUUID)),
    LOWER(CONVERT(NVARCHAR(36), w.DescendantUUID)),
    w.Depth,
    N'Containment'
FROM @ArtWalk AS w
WHERE w.IsCycle = 0 AND w.Depth <= 32;

-- 15b. Clean & backfill updated/new Core grant sources
DECLARE @BfTrEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Transcripts');
DECLARE @BfNsEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Sessions');
DECLARE @BfNspEntityId UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[Entity] WHERE [Name] = N'MJ: Notetaker Session Participants');
DECLARE @BfNowUtc DATETIMEOFFSET(7) = GETUTCDATE();

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE ([SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE' AND [SourceKind] = N'ResourcePermission')
   OR ([SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D' AND [SourceKind] = N'ArtifactPermission')
   OR ([SourceEntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A' AND [SourceKind] = N'Owner')
   OR ([SourceEntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND [SourceKind] = N'Owner')
   OR ([SourceEntityID] = 'D4B4E749-81D8-4341-AE73-19B866CC20E6' AND [SourceKind] = N'Team')
   OR ([SourceEntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND [SourceKind] = N'Owner')
   OR (@BfTrEntityId IS NOT NULL AND [SourceEntityID] = @BfTrEntityId AND [SourceKind] = N'Owner')
   OR (@BfNsEntityId IS NOT NULL AND [SourceEntityID] = @BfNsEntityId AND [SourceKind] = N'Owner')
   OR (@BfNspEntityId IS NOT NULL AND [SourceEntityID] = @BfNspEntityId AND [SourceKind] = N'Team');

-- Source: ResourcePermission (with Slice 4 Conversation/Transcript/Notetaker guards)
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    rt.[EntityID],
    parsed.RecUuid,
    CASE
        WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
        WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
        ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
    END,
    rp.[Type],
    CASE WHEN rp.[Type] = N'User' THEN rp.[UserID] ELSE rp.[RoleID] END,
    1,
    CASE
        WHEN rp.[PermissionLevel] IN (N'Edit', N'Owner')
             AND (rt.[EntityID] <> @BfTrEntityId OR @BfTrEntityId IS NULL)
             AND (rt.[EntityID] <> @BfNsEntityId OR @BfNsEntityId IS NULL)
            THEN 1
        ELSE 0
    END,
    CASE
        WHEN rp.[PermissionLevel] = N'Owner'
             AND (rt.[EntityID] <> @BfTrEntityId OR @BfTrEntityId IS NULL)
             AND (rt.[EntityID] <> @BfNsEntityId OR @BfNsEntityId IS NULL)
            THEN 1
        ELSE 0
    END,
    CASE
        WHEN rp.[PermissionLevel] = N'Owner'
             AND (rt.[EntityID] <> @BfTrEntityId OR @BfTrEntityId IS NULL)
             AND (rt.[EntityID] <> @BfNsEntityId OR @BfNsEntityId IS NULL)
            THEN 1
        ELSE 0
    END,
    CASE WHEN rp.[Type] = N'User' THEN 0 ELSE 1 END,
    0,
    1,
    N'ResourcePermission',
    '201852E1-4587-EF11-8473-6045BDF077EE',
    LOWER(CONVERT(NVARCHAR(36), rp.[ID])),
    rp.[EndSharingAt]
FROM [${flyway:defaultSchema}].[ResourcePermission] AS rp
INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
    ON rt.[ID] = rp.[ResourceTypeID]
CROSS APPLY (
    SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM rp.[ResourceRecordID]) AS TrimmedKey
) AS tk
CROSS APPLY (
    SELECT
        LOWER(tk.TrimmedKey) AS NormKey,
        CASE
            WHEN LEN(tk.TrimmedKey) = 39 AND UPPER(LEFT(tk.TrimmedKey, 3)) = N'ID|'
                THEN TRY_CONVERT(UNIQUEIDENTIFIER, SUBSTRING(tk.TrimmedKey, 4, 36))
            WHEN LEN(tk.TrimmedKey) = 36
                THEN TRY_CONVERT(UNIQUEIDENTIFIER, tk.TrimmedKey)
            ELSE NULL
        END AS RecUuid
) AS parsed
WHERE rp.[Status] = N'Approved'
  AND rt.[EntityID] IS NOT NULL
  AND rp.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
  AND rp.[ResourceRecordID] IS NOT NULL
  AND DATALENGTH(tk.TrimmedKey) > 0
  AND ((rp.[Type] = N'User' AND rp.[UserID] IS NOT NULL) OR (rp.[Type] = N'Role' AND rp.[RoleID] IS NOT NULL))
  AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @BfNowUtc)
  AND (
      rt.[EntityID] <> '13248F34-2837-EF11-86D4-6045BDEE16E6'
      OR EXISTS (
          SELECT 1
          FROM [${flyway:defaultSchema}].[Conversation] AS c
          WHERE c.[ID] = parsed.RecUuid
            AND c.[__mj_DeletedAt] IS NULL
            AND (c.[TypeID] IS NULL OR c.[TypeID] <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')
            AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
      )
  )
  AND (
      @BfTrEntityId IS NULL
      OR rt.[EntityID] <> @BfTrEntityId
      OR EXISTS (
          SELECT 1
          FROM [${flyway:defaultSchema}].[Transcript] AS t
          WHERE t.[ID] = parsed.RecUuid
            AND t.[VisibilityScope] = N'Shared'
      )
  )
  AND (
      @BfNsEntityId IS NULL
      OR rt.[EntityID] <> @BfNsEntityId
      OR EXISTS (
          SELECT 1
          FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
          WHERE ns.[ID] = parsed.RecUuid
            AND ns.[VisibilityScope] = N'Shared'
      )
  );

-- Source: ArtifactPermission (with Slice 4 delegation clamp & Shared NotetakerSession guard)
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
    ap.[ArtifactID],
    LOWER(CONVERT(NVARCHAR(36), ap.[ArtifactID])),
    N'User',
    ap.[UserID],
    1,
    CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE ap.[CanEdit] END,
    CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE ap.[CanDelete] END,
    CASE WHEN a.[DelegateEntityID] IS NOT NULL AND a.[DelegateRecordID] IS NOT NULL THEN 0 ELSE ap.[CanShare] END,
    0,
    0,
    1,
    N'ArtifactPermission',
    '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
    LOWER(CONVERT(NVARCHAR(36), ap.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
INNER JOIN [${flyway:defaultSchema}].[Artifact] AS a
    ON a.[ID] = ap.[ArtifactID]
WHERE (ap.[CanRead] = 1 OR ap.[CanEdit] = 1 OR ap.[CanDelete] = 1 OR ap.[CanShare] = 1)
  AND (
      (a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL)
      OR (
          @BfNsEntityId IS NOT NULL
          AND a.[DelegateEntityID] = @BfNsEntityId
          AND EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
              WHERE ns.[ID] = a.[DelegateRecordUUID]
                AND ns.[VisibilityScope] = N'Shared'
          )
      )
  );

-- Source: ProjectOwner
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
    p.[ID],
    LOWER(CONVERT(NVARCHAR(36), p.[ID])),
    CASE WHEN p.[OwnerUserID] IS NULL THEN N'Everyone' ELSE N'User' END,
    p.[OwnerUserID],
    1,
    CASE WHEN p.[OwnerUserID] IS NOT NULL THEN 1 ELSE 0 END,
    CASE WHEN p.[OwnerUserID] IS NOT NULL THEN 1 ELSE 0 END,
    CASE WHEN p.[OwnerUserID] IS NOT NULL THEN 1 ELSE 0 END,
    CASE WHEN p.[OwnerUserID] IS NULL THEN 3 ELSE 0 END,
    0,
    1,
    N'Owner',
    'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
    LOWER(CONVERT(NVARCHAR(36), p.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[Project] AS p;

-- Source: ConversationOwner
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    '13248F34-2837-EF11-86D4-6045BDEE16E6',
    c.[ID],
    LOWER(CONVERT(NVARCHAR(36), c.[ID])),
    N'User',
    c.[UserID],
    1,
    1,
    1,
    1,
    0,
    0,
    1,
    N'Owner',
    '13248F34-2837-EF11-86D4-6045BDEE16E6',
    LOWER(CONVERT(NVARCHAR(36), c.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[Conversation] AS c
WHERE c.[__mj_DeletedAt] IS NULL
  AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
  AND c.[UserID] IS NOT NULL;

-- Source: AgentChannelParticipant
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    '13248F34-2837-EF11-86D4-6045BDEE16E6',
    acp.[AgentChannelID],
    LOWER(CONVERT(NVARCHAR(36), acp.[AgentChannelID])),
    N'User',
    acp.[UserID],
    1,
    1,
    0,
    0,
    1,
    0,
    1,
    N'Team',
    'D4B4E749-81D8-4341-AE73-19B866CC20E6',
    LOWER(CONVERT(NVARCHAR(36), acp.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[AgentChannelParticipant] AS acp
INNER JOIN [${flyway:defaultSchema}].[Conversation] AS c
    ON c.[ID] = acp.[AgentChannelID]
WHERE c.[__mj_DeletedAt] IS NULL
  AND c.[TypeID] = '09E7A069-DB29-4329-BB29-4DF8CB998D94'
  AND (c.[AnchorType] IS NULL OR c.[LinkedEntityID] IS NULL OR c.[LinkedRecordID] IS NULL)
  AND acp.[UserID] IS NOT NULL;

-- Source: ArtifactOwner
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
    a.[ID],
    LOWER(CONVERT(NVARCHAR(36), a.[ID])),
    N'User',
    a.[UserID],
    1,
    CASE WHEN a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL THEN 1 ELSE 0 END,
    CASE WHEN a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL THEN 1 ELSE 0 END,
    CASE WHEN a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL THEN 1 ELSE 0 END,
    0,
    0,
    1,
    N'Owner',
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
    LOWER(CONVERT(NVARCHAR(36), a.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[Artifact] AS a
WHERE a.[UserID] IS NOT NULL
  AND (
      (a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL)
      OR (
          @BfNsEntityId IS NOT NULL
          AND a.[DelegateEntityID] = @BfNsEntityId
          AND EXISTS (
              SELECT 1
              FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
              WHERE ns.[ID] = a.[DelegateRecordUUID]
                AND ns.[VisibilityScope] = N'Shared'
          )
      )
  );

-- Source: TranscriptOwner
IF @BfTrEntityId IS NOT NULL
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @BfTrEntityId,
        t.[ID],
        LOWER(CONVERT(NVARCHAR(36), t.[ID])),
        N'User',
        t.[OwnerUserID],
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @BfTrEntityId,
        LOWER(CONVERT(NVARCHAR(36), t.[ID])),
        NULL
    FROM [${flyway:defaultSchema}].[Transcript] AS t
    WHERE t.[OwnerUserID] IS NOT NULL;
END;

-- Source: NotetakerSessionOwner
IF @BfNsEntityId IS NOT NULL
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
        ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
         [CanRead], [CanUpdate], [CanDelete], [CanShare],
         [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
         [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
    SELECT
        @BfNsEntityId,
        ns.[ID],
        LOWER(CONVERT(NVARCHAR(36), ns.[ID])),
        N'User',
        ns.[OwnerUserID],
        1,
        1,
        1,
        1,
        0,
        0,
        1,
        N'Owner',
        @BfNsEntityId,
        LOWER(CONVERT(NVARCHAR(36), ns.[ID])),
        NULL
    FROM [${flyway:defaultSchema}].[NotetakerSession] AS ns
    WHERE ns.[OwnerUserID] IS NOT NULL;
END;

-- Source: TranscriptParticipant & NotetakerSessionParticipant
IF @BfNspEntityId IS NOT NULL
BEGIN
    IF @BfTrEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @BfTrEntityId,
            ns.[TranscriptID],
            LOWER(CONVERT(NVARCHAR(36), ns.[TranscriptID])),
            N'User',
            nsp.[UserID],
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @BfNspEntityId,
            LOWER(CONVERT(NVARCHAR(36), nsp.[ID])),
            NULL
        FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = nsp.[NotetakerSessionID]
        INNER JOIN [${flyway:defaultSchema}].[Transcript] AS t
            ON t.[ID] = ns.[TranscriptID]
        WHERE ns.[TranscriptID] IS NOT NULL
          AND ns.[OwnerUserID] = t.[OwnerUserID]
          AND t.[VisibilityScope] IN (N'Participants', N'Shared')
          AND nsp.[CanRead] = 1
          AND nsp.[UserID] IS NOT NULL;
    END;

    IF @BfNsEntityId IS NOT NULL
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            @BfNsEntityId,
            nsp.[NotetakerSessionID],
            LOWER(CONVERT(NVARCHAR(36), nsp.[NotetakerSessionID])),
            N'User',
            nsp.[UserID],
            1,
            0,
            0,
            0,
            1,
            0,
            1,
            N'Team',
            @BfNspEntityId,
            LOWER(CONVERT(NVARCHAR(36), nsp.[ID])),
            NULL
        FROM [${flyway:defaultSchema}].[NotetakerSessionParticipant] AS nsp
        INNER JOIN [${flyway:defaultSchema}].[NotetakerSession] AS ns
            ON ns.[ID] = nsp.[NotetakerSessionID]
        WHERE ns.[VisibilityScope] IN (N'Participants', N'Shared')
          AND nsp.[CanRead] = 1
          AND nsp.[UserID] IS NOT NULL;
    END;
END;

-- 15c. Atomic Entity flips (RecordGrant + HasContainmentClosure + child LegacyRowFilter)
UPDATE [${flyway:defaultSchema}].[Entity]
   SET [HasContainmentClosure] = 1
 WHERE [ID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';

UPDATE [${flyway:defaultSchema}].[Entity]
   SET [RecordAccessModel] = N'RecordGrant'
 WHERE [ID] IN (
     'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A', -- MJ: Projects
     '13248F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Conversations
     'B46E1990-487D-45D6-B91E-A77D58ED0229', -- MJ: Comments
     '02E26617-130C-4A5A-B4D2-76F06F01C6A1', -- MJ: Field Suggestions
     'F48D2341-8667-40BB-BCA8-87D7F80E16CD', -- MJ: Artifacts
     '29248F34-2837-EF11-86D4-6045BDEE16E6'  -- MJ: Files
 )
    OR [Name] IN (N'MJ: Transcripts', N'MJ: Notetaker Sessions');

UPDATE [${flyway:defaultSchema}].[Entity]
   SET [RecordAccessModel] = N'LegacyRowFilter'
 WHERE [Name] IN (
     N'MJ: Artifact Versions',
     N'MJ: Artifact Version Attributes',
     N'MJ: Artifact Permissions',
     N'MJ: Collection Permissions',
     N'MJ: Collection Artifacts',
     N'MJ: File Entity Record Links',
     N'MJ: Record Artifacts'
 );
GO

-- -----------------------------------------------------------------------------
-- 16. SQL Server Compile-Barrier Effective Principals TVF
--     Materializes vwUserEffectivePrincipals once per statement into a tiny
--     clustered @out table variable (1-20 rows) so SQL Server SP/security-policy
--     compilation avoids multiplying 8 UNION ALL branches across nested triggers.
--     Fail-closed cross-user guard prevents non-bypass callers from querying any
--     user other than SESSION_CONTEXT('mj.user_id').
-- -----------------------------------------------------------------------------
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_user_effective_principals](@UserID UNIQUEIDENTIFIER)
RETURNS @out TABLE (
    [UserID]            UNIQUEIDENTIFIER NOT NULL,
    [PrincipalType]     NVARCHAR(50) COLLATE DATABASE_DEFAULT NOT NULL,
    [PrincipalID]       UNIQUEIDENTIFIER NOT NULL,
    [MaxVisibilityTier] TINYINT NOT NULL,
    [ViaHierarchy]      BIT NOT NULL,
    PRIMARY KEY CLUSTERED ([PrincipalType], [PrincipalID], [UserID], [MaxVisibilityTier], [ViaHierarchy])
)
WITH SCHEMABINDING
AS
BEGIN
    IF @UserID IS NULL OR @UserID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
        RETURN;

    DECLARE @SessionUserID UNIQUEIDENTIFIER = TRY_CONVERT(
        UNIQUEIDENTIFIER,
        NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'')
    );
    IF IS_MEMBER(N'mj_rls_bypass') = 0
       AND IS_MEMBER(N'db_owner') = 0
       AND (@SessionUserID IS NULL OR @UserID <> @SessionUserID)
        RETURN;

    INSERT INTO @out ([UserID], [PrincipalType], [PrincipalID], [MaxVisibilityTier], [ViaHierarchy])
    SELECT DISTINCT
        uep.[UserID],
        uep.[PrincipalType],
        uep.[PrincipalID],
        uep.[MaxVisibilityTier],
        uep.[ViaHierarchy]
    FROM [${flyway:defaultSchema}].[vwUserEffectivePrincipals] AS uep
    WHERE uep.[UserID] = @UserID;

    RETURN;
END;
GO

REVOKE SELECT ON [${flyway:defaultSchema}].[fn_mj_rls_user_effective_principals] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
GO






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
--
-- Contains CodeGen output for Slice 4 Polymorphic Cutover columns & indexes:
--   - MJ: Conversations (+ LinkedRecordUUID persisted computed UUID + index)
--   - MJ: Comments / Field Suggestions / Agent Channels (inherited LinkedRecordUUID)
--   - MJ: Artifacts (+ DelegateRecordUUID persisted computed UUID + index)
--   - MJ: Record Artifacts (+ RecordUUID persisted computed UUID + index)
--   - MJ: File Entity Record Links (+ RecordUUID persisted computed UUID + index)
--   - MJ: Collection Artifacts (+ denormalized ArtifactID + covering index)
--   - Regenerated base views, CRUD sprocs, permissions, and polymorphic FK
--     EntityIndex/EntityUniqueKey sync rows.
-- =============================================================================
/* SQL text to insert 5 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '07bcc1ac-5e15-404f-becf-75d8ca566d6a' OR (EntityID = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND Name = 'ArtifactID')) BEGIN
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
            '07bcc1ac-5e15-404f-becf-75d8ca566d6a',
            'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111', -- Entity: MJ: Collection Artifacts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'),
            'ArtifactID',
            'Artifact ID',
            'Denormalized parent Artifact.ID synchronized from ArtifactVersion.ArtifactID by database triggers to eliminate two-hop joins in Native RLS predicates on Artifact.',
            'uniqueidentifier',
            16,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '20c01a00-cb6e-445a-b767-33aa48473641' OR (EntityID = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'LinkedRecordUUID')) BEGIN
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
            '20c01a00-cb6e-445a-b767-33aa48473641',
            '13248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Conversations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6'),
            'LinkedRecordUUID',
            'Linked Record UUID',
            'Persisted canonical UUID parsed from LinkedRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4e87df2-75e5-4f08-9e34-7a6390e75b26' OR (EntityID = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'RecordUUID')) BEGIN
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
            'b4e87df2-75e5-4f08-9e34-7a6390e75b26',
            '2B248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: File Entity Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6'),
            'RecordUUID',
            'Record UUID',
            'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9a4ca369-c8f9-4e1c-a8eb-cd35ca1631bd' OR (EntityID = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND Name = 'DelegateRecordUUID')) BEGIN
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
            '9a4ca369-c8f9-4e1c-a8eb-cd35ca1631bd',
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD', -- Entity: MJ: Artifacts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'),
            'DelegateRecordUUID',
            'Delegate Record UUID',
            'Persisted canonical UUID parsed from DelegateRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant and containment closure joins.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '26044d66-131a-4b66-ad79-057976971027' OR (EntityID = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND Name = 'RecordUUID')) BEGIN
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
            '26044d66-131a-4b66-ad79-057976971027',
            'E70CB104-6DDB-4590-938B-988D5ECCBA80', -- Entity: MJ: Record Artifacts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80'),
            'RecordUUID',
            'Record UUID',
            'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            1,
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

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) SELECT '5fb9d363-bbcd-4201-946a-fe5d5778f72c', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_ID_UserID', 'ID,UserID', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityUniqueKey] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'UQ_UserConnectedAccount_ID_UserID');

/* SQL text to sync entity indexes (7 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '758eff7c-a3b6-43a4-a2cf-662b2eb8c07b', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_UserID_CreatedAt_Active', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([__mj_DeletedAt] IS NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f4f9e912-0c13-41bb-b4bc-b6ddfb26e8b5', ei.[ID], '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fd43a4c2-4d12-4971-adb9-410d12fddf6e', ei.[ID], '6B5817F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '31237fc0-ce91-4aa1-a4bd-9aeb4e111d82', ei.[ID], '144E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5ff8333e-8252-47b7-b741-39ae6f15429e', ei.[ID], '8E462B25-1DAD-4D39-A450-7CCEA688C75D', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0b5de8d3-322f-4a9c-87a8-b0516c102e9a', ei.[ID], '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '565b0669-13e1-43fe-892d-92e676efcd90', ei.[ID], '824E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0c2d526b-8d9a-4638-a42c-fb5c0bb26b60', ei.[ID], '34120559-280E-43A9-9BD5-63959C192B31', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f9fbb6fb-d703-4153-bc77-a2f5918c78a7', ei.[ID], '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 8, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6db3a973-7c56-43ce-9f9d-2c7198940faa', ei.[ID], 'EB07B3D0-FF8B-43AD-A612-01340C796652', NULL, 9, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b6e4da2b-8bd4-49a2-9ecc-407b537fe568', ei.[ID], '83E9FBC5-ED0F-4F37-BF90-29DD94CDED94', NULL, 10, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1d0d4994-2ea1-4de3-a549-f54589ca9783', ei.[ID], '114E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 11, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dbf64507-1414-4873-9c0f-b6c43cdbf03b', ei.[ID], '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 12, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 12);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a9dd769d-2b02-4daa-b78a-e808f6b7c323', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IX_Conversation_LinkedEntityID_LinkedRecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([LinkedEntityID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0fbc3f0c-bf52-4256-977d-4006c3d2874f', ei.[ID], '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '332c3a6f-5386-45f9-9d59-0c1f88eadf8c', ei.[ID], '20C01A00-CB6E-445A-B767-33AA48473641', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b93a1b65-f877-45dc-8352-ba76eb88d3a8', '2B248F34-2837-EF11-86D4-6045BDEE16E6', 'IX_FileEntityRecordLink_EntityID_RecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IX_FileEntityRecordLink_EntityID_RecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '71653931-944e-45f8-91da-781774191345', ei.[ID], '1F4417F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ced64e19-9147-4b57-97e1-93d422d446bf', ei.[ID], 'B4E87DF2-75E5-4F08-9E34-7A6390E75B26', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '426d6b0f-daf3-46ed-8449-e52a328b6050', ei.[ID], '1E4417F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f8b4d690-4a6e-45df-b261-8517d7c03cc3', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UQ_UserConnectedAccount_ID_UserID', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND existing.[Name] = 'UQ_UserConnectedAccount_ID_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd3528289-2c03-4d63-ae2a-3a1e7339dd4a', ei.[ID], '457E1569-FAB4-4FBB-8DC2-80F2827FBD6B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_ID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1cf0500c-1f63-44cd-aabd-d51859025848', ei.[ID], '27AA51BB-1C72-49D2-B989-A33D8494598D', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND ei.[Name] = 'UQ_UserConnectedAccount_ID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd2c894af-e750-48e7-91eb-418d846c5a93', 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111', 'IX_CollectionArtifact_ArtifactID_CollectionID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND existing.[Name] = 'IX_CollectionArtifact_ArtifactID_CollectionID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ebcad582-03bf-4343-beb7-54e5ec123513', ei.[ID], '07BCC1AC-5E15-404F-BECF-75D8CA566D6A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND ei.[Name] = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6ab94973-5c56-42c8-a821-c626b1281e67', ei.[ID], '404DFDE1-20F7-4239-AE42-475923BB5937', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND ei.[Name] = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ed206923-2a14-4cbf-b303-eeaae30f743c', ei.[ID], 'E2D30555-1CE6-46B8-83E0-11F9D910A5E2', NULL, 3, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND ei.[Name] = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8dd517f1-146d-481d-9279-6d736c7e8f8a', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'IX_RecordArtifact_EntityID_RecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND existing.[Name] = 'IX_RecordArtifact_EntityID_RecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8eb477b0-8d25-4592-9324-f1b59bad3f97', ei.[ID], '349AC6BB-C74B-4F7E-AD6F-FE31E3812D61', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IX_RecordArtifact_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '04d89a2a-d6b0-496c-986d-2fb7e102f15d', ei.[ID], '26044D66-131A-4B66-AD79-057976971027', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IX_RecordArtifact_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '199e4e7a-5b51-487b-a867-58ee552aaf02', ei.[ID], '13E09997-AE2F-4678-B659-B02688BCC650', NULL, 3, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IX_RecordArtifact_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e288317b-68e8-4966-b9c6-d60601d09fce', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', 'IX_Artifact_DelegateEntityID_DelegateRecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([DelegateEntityID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND existing.[Name] = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2898f21b-5c82-410d-b8f8-204f5eea819a', ei.[ID], '1E659159-B093-4F1F-AEDC-51785178F448', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd820b742-ec88-448e-ae59-3de45580126e', ei.[ID], '9A4CA369-C8F9-4E1C-A8EB-CD35CA1631BD', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

/* Update attributes on "MJ: Conversations" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [SubtypeSelector] = '{"Path": "TypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "TypeID.DriverClass", "BaseClass": "ConversationTypeDriver"}}'
                              WHERE [ID] = '13248F34-2837-EF11-86D4-6045BDEE16E6';

/* Update attributes on "MJ: Comments" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [SubtypeSelector] = '{"Path": "CommentTypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "CommentTypeID.DriverClass", "BaseClass": "CommentTypeDriver"}, "UIDriver": {"Path": "CommentTypeID.UIDriverClass"}}'
                              WHERE [ID] = 'B46E1990-487D-45D6-B91E-A77D58ED0229';

/* Base View SQL for MJ: Agent Channel Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channel Participants
-- Item: vwAgentChannelParticipants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Agent Channel Participants
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AgentChannelParticipant
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAgentChannelParticipants]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAgentChannelParticipants];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAgentChannelParticipants]
AS
SELECT
    a.*,
    MJAgentChannel_AgentChannelID.[Name] AS [AgentChannel],
    MJUser_UserID.[Name] AS [User],
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJConversationDetail_LastSeenDetailID.[ExternalID] AS [LastSeenDetail]
FROM
    [${flyway:defaultSchema}].[AgentChannelParticipant] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwAgentChannels] AS MJAgentChannel_AgentChannelID
  ON
    [a].[AgentChannelID] = MJAgentChannel_AgentChannelID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ConversationDetail] AS MJConversationDetail_LastSeenDetailID
  ON
    [a].[LastSeenDetailID] = MJConversationDetail_LastSeenDetailID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Agent Channel Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channel Participants
-- Item: Permissions for vwAgentChannelParticipants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannelParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Agent Channel Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channel Participants
-- Item: spCreateAgentChannelParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AgentChannelParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAgentChannelParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAgentChannelParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAgentChannelParticipant]
    @ID uniqueidentifier = NULL,
    @AgentChannelID uniqueidentifier,
    @UserID uniqueidentifier,
    @AgentID uniqueidentifier,
    @Role nvarchar(20) = NULL,
    @LastSeenDetailID_Clear bit = 0,
    @LastSeenDetailID uniqueidentifier = NULL,
    @JoinedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AgentChannelParticipant]
            (
                [ID],
                [AgentChannelID],
                [UserID],
                [AgentID],
                [Role],
                [LastSeenDetailID],
                [JoinedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentChannelID,
                @UserID,
                @AgentID,
                ISNULL(@Role, 'Participant'),
                CASE WHEN @LastSeenDetailID_Clear = 1 THEN NULL ELSE ISNULL(@LastSeenDetailID, NULL) END,
                ISNULL(@JoinedAt, getutcdate())
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AgentChannelParticipant]
            (
                [AgentChannelID],
                [UserID],
                [AgentID],
                [Role],
                [LastSeenDetailID],
                [JoinedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentChannelID,
                @UserID,
                @AgentID,
                ISNULL(@Role, 'Participant'),
                CASE WHEN @LastSeenDetailID_Clear = 1 THEN NULL ELSE ISNULL(@LastSeenDetailID, NULL) END,
                ISNULL(@JoinedAt, getutcdate())
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwAgentChannelParticipants] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Agent Channel Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Agent Channel Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channel Participants
-- Item: spUpdateAgentChannelParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AgentChannelParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAgentChannelParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant]
    @ID uniqueidentifier,
    @AgentChannelID uniqueidentifier = NULL,
    @UserID uniqueidentifier = NULL,
    @AgentID uniqueidentifier = NULL,
    @Role nvarchar(20) = NULL,
    @LastSeenDetailID_Clear bit = 0,
    @LastSeenDetailID uniqueidentifier = NULL,
    @JoinedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AgentChannelParticipant]
    SET
        [AgentChannelID] = ISNULL(@AgentChannelID, [AgentChannelID]),
        [UserID] = ISNULL(@UserID, [UserID]),
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [Role] = ISNULL(@Role, [Role]),
        [LastSeenDetailID] = CASE WHEN @LastSeenDetailID_Clear = 1 THEN NULL ELSE ISNULL(@LastSeenDetailID, [LastSeenDetailID]) END,
        [JoinedAt] = ISNULL(@JoinedAt, [JoinedAt]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAgentChannelParticipants] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAgentChannelParticipants]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AgentChannelParticipant table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAgentChannelParticipant]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAgentChannelParticipant];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAgentChannelParticipant
ON [${flyway:defaultSchema}].[AgentChannelParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AgentChannelParticipant]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AgentChannelParticipant] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Agent Channel Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannelParticipant] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Agent Channel Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channel Participants
-- Item: spDeleteAgentChannelParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AgentChannelParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAgentChannelParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AgentChannelParticipant]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Agent Channel Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] TO [cdp_Developer], [cdp_Integration];

/* Base View SQL for MJ: Agent Channels */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channels
-- Item: vwAgentChannels
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Agent Channels
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AgentChannel
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAgentChannels]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAgentChannels];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAgentChannels]
AS
SELECT
    a.*,
    __mj_isa_p1.[UserID],
    __mj_isa_p1.[ExternalID],
    __mj_isa_p1.[Name],
    __mj_isa_p1.[Description],
    __mj_isa_p1.[IsArchived],
    __mj_isa_p1.[LinkedEntityID],
    __mj_isa_p1.[LinkedRecordID],
    __mj_isa_p1.[DataContextID],
    __mj_isa_p1.[Status],
    __mj_isa_p1.[EnvironmentID],
    __mj_isa_p1.[ProjectID],
    __mj_isa_p1.[IsPinned],
    __mj_isa_p1.[TestRunID],
    __mj_isa_p1.[ApplicationScope],
    __mj_isa_p1.[ApplicationID],
    __mj_isa_p1.[DefaultAgentID],
    __mj_isa_p1.[AdditionalData],
    __mj_isa_p1.[RecordingFileID],
    __mj_isa_p1.[EgressID],
    __mj_isa_p1.[VisitorKey],
    __mj_isa_p1.[LastConversationID],
    __mj_isa_p1.[AnchorType],
    __mj_isa_p1.[AnchorKey],
    __mj_isa_p1.[AnchorMetadata],
    __mj_isa_p1.[IsResolved],
    __mj_isa_p1.[ResolvedByUserID],
    __mj_isa_p1.[ResolvedAt],
    __mj_isa_p1.[TypeID],
    __mj_isa_p1.[ParentID],
    __mj_isa_p1.[LinkedRecordUUID]
FROM
    [${flyway:defaultSchema}].[AgentChannel] AS a
INNER JOIN
    [${flyway:defaultSchema}].[Conversation] AS __mj_isa_p1
  ON
    [a].[ID] = __mj_isa_p1.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Agent Channels */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channels
-- Item: Permissions for vwAgentChannels
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAgentChannels] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Agent Channels */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channels
-- Item: spCreateAgentChannel
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AgentChannel
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAgentChannel]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAgentChannel];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAgentChannel]
    @ID uniqueidentifier = NULL,
    @Topic nvarchar(500),
    @ChannelStatus nvarchar(30) = NULL,
    @ReplyBy_Clear bit = 0,
    @ReplyBy datetimeoffset = NULL,
    @ConsecutiveAgentTurns int = NULL,
    @MaxConsecutiveAgentTurns int = NULL,
    @LastHumanMessageAt_Clear bit = 0,
    @LastHumanMessageAt datetimeoffset = NULL,
    @HourlyWakeCount int = NULL,
    @HourlyWakeWindowStart_Clear bit = 0,
    @HourlyWakeWindowStart datetimeoffset = NULL,
    @MaxHourlyWakes int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @ActualID UNIQUEIDENTIFIER = ISNULL(@ID, NEWID())
    INSERT INTO
    [${flyway:defaultSchema}].[AgentChannel]
        (
            [Topic],
                [ChannelStatus],
                [ReplyBy],
                [ConsecutiveAgentTurns],
                [MaxConsecutiveAgentTurns],
                [LastHumanMessageAt],
                [HourlyWakeCount],
                [HourlyWakeWindowStart],
                [MaxHourlyWakes],
                [ID]
        )
    VALUES
        (
            @Topic,
                ISNULL(@ChannelStatus, 'Open'),
                CASE WHEN @ReplyBy_Clear = 1 THEN NULL ELSE ISNULL(@ReplyBy, NULL) END,
                ISNULL(@ConsecutiveAgentTurns, 0),
                ISNULL(@MaxConsecutiveAgentTurns, 10),
                CASE WHEN @LastHumanMessageAt_Clear = 1 THEN NULL ELSE ISNULL(@LastHumanMessageAt, NULL) END,
                ISNULL(@HourlyWakeCount, 0),
                CASE WHEN @HourlyWakeWindowStart_Clear = 1 THEN NULL ELSE ISNULL(@HourlyWakeWindowStart, NULL) END,
                ISNULL(@MaxHourlyWakes, 6),
                @ActualID
        )
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwAgentChannels] WHERE [ID] = @ActualID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Agent Channels */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Agent Channels */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channels
-- Item: spUpdateAgentChannel
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AgentChannel
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAgentChannel]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAgentChannel];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAgentChannel]
    @ID uniqueidentifier,
    @Topic nvarchar(500) = NULL,
    @ChannelStatus nvarchar(30) = NULL,
    @ReplyBy_Clear bit = 0,
    @ReplyBy datetimeoffset = NULL,
    @ConsecutiveAgentTurns int = NULL,
    @MaxConsecutiveAgentTurns int = NULL,
    @LastHumanMessageAt_Clear bit = 0,
    @LastHumanMessageAt datetimeoffset = NULL,
    @HourlyWakeCount int = NULL,
    @HourlyWakeWindowStart_Clear bit = 0,
    @HourlyWakeWindowStart datetimeoffset = NULL,
    @MaxHourlyWakes int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AgentChannel]
    SET
        [Topic] = ISNULL(@Topic, [Topic]),
        [ChannelStatus] = ISNULL(@ChannelStatus, [ChannelStatus]),
        [ReplyBy] = CASE WHEN @ReplyBy_Clear = 1 THEN NULL ELSE ISNULL(@ReplyBy, [ReplyBy]) END,
        [ConsecutiveAgentTurns] = ISNULL(@ConsecutiveAgentTurns, [ConsecutiveAgentTurns]),
        [MaxConsecutiveAgentTurns] = ISNULL(@MaxConsecutiveAgentTurns, [MaxConsecutiveAgentTurns]),
        [LastHumanMessageAt] = CASE WHEN @LastHumanMessageAt_Clear = 1 THEN NULL ELSE ISNULL(@LastHumanMessageAt, [LastHumanMessageAt]) END,
        [HourlyWakeCount] = ISNULL(@HourlyWakeCount, [HourlyWakeCount]),
        [HourlyWakeWindowStart] = CASE WHEN @HourlyWakeWindowStart_Clear = 1 THEN NULL ELSE ISNULL(@HourlyWakeWindowStart, [HourlyWakeWindowStart]) END,
        [MaxHourlyWakes] = ISNULL(@MaxHourlyWakes, [MaxHourlyWakes]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAgentChannels] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAgentChannels]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AgentChannel table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAgentChannel]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAgentChannel];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAgentChannel
ON [${flyway:defaultSchema}].[AgentChannel]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AgentChannel]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AgentChannel] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Agent Channels */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAgentChannel] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Agent Channels */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Agent Channels
-- Item: spDeleteAgentChannel
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AgentChannel
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAgentChannel]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAgentChannel];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAgentChannel]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AgentChannel]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Agent Channels */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAgentChannel] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for Artifact */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EnvironmentID in table Artifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Artifact_EnvironmentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EnvironmentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Artifact_EnvironmentID ON [${flyway:defaultSchema}].[Artifact] ([EnvironmentID]);

-- Index for foreign key TypeID in table Artifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Artifact_TypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Artifact_TypeID ON [${flyway:defaultSchema}].[Artifact] ([TypeID]);

-- Index for foreign key UserID in table Artifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Artifact_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Artifact_UserID ON [${flyway:defaultSchema}].[Artifact] ([UserID]);

-- Index for foreign key DelegateEntityID in table Artifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Artifact_DelegateEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DelegateEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Artifact_DelegateEntityID ON [${flyway:defaultSchema}].[Artifact] ([DelegateEntityID]);

-- Index for foreign key DelegateRecordID in table Artifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Artifact_DelegateRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Artifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DelegateRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Artifact_DelegateRecordID ON [${flyway:defaultSchema}].[Artifact] ([DelegateRecordID]);

/* Base View SQL for MJ: Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: vwArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Artifacts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Artifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwArtifacts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwArtifacts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwArtifacts]
AS
SELECT
    a.*,
    MJEnvironment_EnvironmentID.[Name] AS [Environment],
    MJArtifactType_TypeID.[Name] AS [Type],
    MJUser_UserID.[Name] AS [User],
    MJEntity_DelegateEntityID.[Name] AS [DelegateEntity]
FROM
    [${flyway:defaultSchema}].[Artifact] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Environment] AS MJEnvironment_EnvironmentID
  ON
    [a].[EnvironmentID] = MJEnvironment_EnvironmentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactType] AS MJArtifactType_TypeID
  ON
    [a].[TypeID] = MJArtifactType_TypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_DelegateEntityID
  ON
    [a].[DelegateEntityID] = MJEntity_DelegateEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: Permissions for vwArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: spCreateArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Artifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateArtifact]
    @ID uniqueidentifier = NULL,
    @EnvironmentID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @TypeID uniqueidentifier,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @UserID uniqueidentifier,
    @Visibility nvarchar(20) = NULL,
    @DelegateEntityID_Clear bit = 0,
    @DelegateEntityID uniqueidentifier = NULL,
    @DelegateRecordID_Clear bit = 0,
    @DelegateRecordID nvarchar(700) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Artifact]
            (
                [ID],
                [EnvironmentID],
                [Name],
                [Description],
                [TypeID],
                [Comments],
                [UserID],
                [Visibility],
                [DelegateEntityID],
                [DelegateRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @TypeID,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                @UserID,
                ISNULL(@Visibility, 'Always'),
                CASE WHEN @DelegateEntityID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateEntityID, NULL) END,
                CASE WHEN @DelegateRecordID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateRecordID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Artifact]
            (
                [EnvironmentID],
                [Name],
                [Description],
                [TypeID],
                [Comments],
                [UserID],
                [Visibility],
                [DelegateEntityID],
                [DelegateRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @TypeID,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                @UserID,
                ISNULL(@Visibility, 'Always'),
                CASE WHEN @DelegateEntityID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateEntityID, NULL) END,
                CASE WHEN @DelegateRecordID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateRecordID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwArtifacts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: spUpdateArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Artifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateArtifact]
    @ID uniqueidentifier,
    @EnvironmentID uniqueidentifier = NULL,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @TypeID uniqueidentifier = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @UserID uniqueidentifier = NULL,
    @Visibility nvarchar(20) = NULL,
    @DelegateEntityID_Clear bit = 0,
    @DelegateEntityID uniqueidentifier = NULL,
    @DelegateRecordID_Clear bit = 0,
    @DelegateRecordID nvarchar(700) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Artifact]
    SET
        [EnvironmentID] = ISNULL(@EnvironmentID, [EnvironmentID]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [TypeID] = ISNULL(@TypeID, [TypeID]),
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [UserID] = ISNULL(@UserID, [UserID]),
        [Visibility] = ISNULL(@Visibility, [Visibility]),
        [DelegateEntityID] = CASE WHEN @DelegateEntityID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateEntityID, [DelegateEntityID]) END,
        [DelegateRecordID] = CASE WHEN @DelegateRecordID_Clear = 1 THEN NULL ELSE ISNULL(@DelegateRecordID, [DelegateRecordID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwArtifacts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwArtifacts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Artifact table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateArtifact]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateArtifact];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateArtifact
ON [${flyway:defaultSchema}].[Artifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Artifact]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Artifact] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifacts
-- Item: spDeleteArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Artifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteArtifact]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Artifact]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for CollectionArtifact */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key CollectionID in table CollectionArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CollectionArtifact_CollectionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CollectionArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CollectionArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CollectionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_CollectionArtifact_CollectionID ON [${flyway:defaultSchema}].[CollectionArtifact] ([CollectionID]);

-- Index for foreign key ArtifactVersionID in table CollectionArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CollectionArtifact_ArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CollectionArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CollectionArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_CollectionArtifact_ArtifactVersionID ON [${flyway:defaultSchema}].[CollectionArtifact] ([ArtifactVersionID]);

/* Base View SQL for MJ: Collection Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: vwCollectionArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Collection Artifacts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  CollectionArtifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwCollectionArtifacts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwCollectionArtifacts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwCollectionArtifacts]
AS
SELECT
    c.*,
    MJCollection_CollectionID.[Name] AS [Collection],
    MJArtifactVersion_ArtifactVersionID.[Name] AS [ArtifactVersion]
FROM
    [${flyway:defaultSchema}].[CollectionArtifact] AS c
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Collection] AS MJCollection_CollectionID
  ON
    [c].[CollectionID] = MJCollection_CollectionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_ArtifactVersionID
  ON
    [c].[ArtifactVersionID] = MJArtifactVersion_ArtifactVersionID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Collection Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: Permissions for vwCollectionArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwCollectionArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Collection Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: spCreateCollectionArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR CollectionArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateCollectionArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateCollectionArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateCollectionArtifact]
    @ID uniqueidentifier = NULL,
    @CollectionID uniqueidentifier,
    @Sequence int = NULL,
    @ArtifactVersionID uniqueidentifier,
    @ContextDescription_Clear bit = 0,
    @ContextDescription nvarchar(MAX) = NULL,
    @Preload bit = NULL,
    @ArtifactID_Clear bit = 0,
    @ArtifactID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[CollectionArtifact]
            (
                [ID],
                [CollectionID],
                [Sequence],
                [ArtifactVersionID],
                [ContextDescription],
                [Preload],
                [ArtifactID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @CollectionID,
                ISNULL(@Sequence, 0),
                @ArtifactVersionID,
                CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, NULL) END,
                ISNULL(@Preload, 0),
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[CollectionArtifact]
            (
                [CollectionID],
                [Sequence],
                [ArtifactVersionID],
                [ContextDescription],
                [Preload],
                [ArtifactID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @CollectionID,
                ISNULL(@Sequence, 0),
                @ArtifactVersionID,
                CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, NULL) END,
                ISNULL(@Preload, 0),
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwCollectionArtifacts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Collection Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Collection Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: spUpdateCollectionArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR CollectionArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateCollectionArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateCollectionArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateCollectionArtifact]
    @ID uniqueidentifier,
    @CollectionID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @ArtifactVersionID uniqueidentifier = NULL,
    @ContextDescription_Clear bit = 0,
    @ContextDescription nvarchar(MAX) = NULL,
    @Preload bit = NULL,
    @ArtifactID_Clear bit = 0,
    @ArtifactID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[CollectionArtifact]
    SET
        [CollectionID] = ISNULL(@CollectionID, [CollectionID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [ArtifactVersionID] = ISNULL(@ArtifactVersionID, [ArtifactVersionID]),
        [ContextDescription] = CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, [ContextDescription]) END,
        [Preload] = ISNULL(@Preload, [Preload]),
        [ArtifactID] = CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, [ArtifactID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwCollectionArtifacts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwCollectionArtifacts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CollectionArtifact table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateCollectionArtifact]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateCollectionArtifact];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateCollectionArtifact
ON [${flyway:defaultSchema}].[CollectionArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[CollectionArtifact]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[CollectionArtifact] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Collection Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Collection Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Collection Artifacts
-- Item: spDeleteCollectionArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR CollectionArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteCollectionArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteCollectionArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteCollectionArtifact]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[CollectionArtifact]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Collection Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCollectionArtifact] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View SQL for MJ: Comments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Comments
-- Item: vwComments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Comments
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Comment
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwComments]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwComments];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwComments]
AS
SELECT
    c.*,
    __mj_isa_p1.[UserID],
    __mj_isa_p1.[ExternalID],
    __mj_isa_p1.[Name],
    __mj_isa_p1.[Description],
    __mj_isa_p1.[IsArchived],
    __mj_isa_p1.[LinkedEntityID],
    __mj_isa_p1.[LinkedRecordID],
    __mj_isa_p1.[DataContextID],
    __mj_isa_p1.[Status],
    __mj_isa_p1.[EnvironmentID],
    __mj_isa_p1.[ProjectID],
    __mj_isa_p1.[IsPinned],
    __mj_isa_p1.[TestRunID],
    __mj_isa_p1.[ApplicationScope],
    __mj_isa_p1.[ApplicationID],
    __mj_isa_p1.[DefaultAgentID],
    __mj_isa_p1.[AdditionalData],
    __mj_isa_p1.[RecordingFileID],
    __mj_isa_p1.[EgressID],
    __mj_isa_p1.[VisitorKey],
    __mj_isa_p1.[LastConversationID],
    __mj_isa_p1.[AnchorType],
    __mj_isa_p1.[AnchorKey],
    __mj_isa_p1.[AnchorMetadata],
    __mj_isa_p1.[IsResolved],
    __mj_isa_p1.[ResolvedByUserID],
    __mj_isa_p1.[ResolvedAt],
    __mj_isa_p1.[TypeID],
    __mj_isa_p1.[ParentID],
    __mj_isa_p1.[LinkedRecordUUID],
    MJCommentType_CommentTypeID.[Name] AS [CommentType]
FROM
    [${flyway:defaultSchema}].[Comment] AS c
INNER JOIN
    [${flyway:defaultSchema}].[Conversation] AS __mj_isa_p1
  ON
    [c].[ID] = __mj_isa_p1.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[CommentType] AS MJCommentType_CommentTypeID
  ON
    [c].[CommentTypeID] = MJCommentType_CommentTypeID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwComments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Comments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Comments
-- Item: Permissions for vwComments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwComments] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwComments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Comments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Comments
-- Item: spCreateComment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Comment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateComment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateComment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateComment]
    @ID uniqueidentifier = NULL,
    @CommentTypeID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @ActualID UNIQUEIDENTIFIER = ISNULL(@ID, NEWID())
    INSERT INTO
    [${flyway:defaultSchema}].[Comment]
        (
            [CommentTypeID],
                [ID]
        )
    VALUES
        (
            CASE WHEN @CommentTypeID = '00000000-0000-0000-0000-000000000000' THEN '4B3A3797-EFA5-419F-80FF-F9515E5F4AA8' ELSE ISNULL(@CommentTypeID, '4B3A3797-EFA5-419F-80FF-F9515E5F4AA8') END,
                @ActualID
        )
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwComments] WHERE [ID] = @ActualID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] TO [cdp_UI];

/* spCreate Permissions for MJ: Comments */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateComment] TO [cdp_UI];

/* spUpdate SQL for MJ: Comments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Comments
-- Item: spUpdateComment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Comment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateComment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateComment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateComment]
    @ID uniqueidentifier,
    @CommentTypeID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Comment]
    SET
        [CommentTypeID] = ISNULL(@CommentTypeID, [CommentTypeID]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwComments] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwComments]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Comment table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateComment]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateComment];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateComment
ON [${flyway:defaultSchema}].[Comment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Comment]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Comment] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Comments */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateComment] TO [cdp_UI];

/* spDelete SQL for MJ: Comments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Comments
-- Item: spDeleteComment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Comment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteComment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteComment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteComment]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Comment]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Comments */;

/* Index for Foreign Keys for Conversation */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_UserID ON [${flyway:defaultSchema}].[Conversation] ([UserID]);

-- Index for foreign key LinkedEntityID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_LinkedEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LinkedEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_LinkedEntityID ON [${flyway:defaultSchema}].[Conversation] ([LinkedEntityID]);

-- Index for foreign key LinkedRecordID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_LinkedRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LinkedRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_LinkedRecordID ON [${flyway:defaultSchema}].[Conversation] ([LinkedRecordID]);

-- Index for foreign key DataContextID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_DataContextID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DataContextID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_DataContextID ON [${flyway:defaultSchema}].[Conversation] ([DataContextID]);

-- Index for foreign key EnvironmentID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_EnvironmentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EnvironmentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_EnvironmentID ON [${flyway:defaultSchema}].[Conversation] ([EnvironmentID]);

-- Index for foreign key ProjectID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_ProjectID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProjectID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_ProjectID ON [${flyway:defaultSchema}].[Conversation] ([ProjectID]);

-- Index for foreign key TestRunID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_TestRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TestRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_TestRunID ON [${flyway:defaultSchema}].[Conversation] ([TestRunID]);

-- Index for foreign key ApplicationID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_ApplicationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ApplicationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_ApplicationID ON [${flyway:defaultSchema}].[Conversation] ([ApplicationID]);

-- Index for foreign key DefaultAgentID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_DefaultAgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultAgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_DefaultAgentID ON [${flyway:defaultSchema}].[Conversation] ([DefaultAgentID]);

-- Index for foreign key RecordingFileID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_RecordingFileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordingFileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_RecordingFileID ON [${flyway:defaultSchema}].[Conversation] ([RecordingFileID]);

-- Index for foreign key LastConversationID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_LastConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LastConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_LastConversationID ON [${flyway:defaultSchema}].[Conversation] ([LastConversationID]);

-- Index for foreign key ResolvedByUserID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_ResolvedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResolvedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_ResolvedByUserID ON [${flyway:defaultSchema}].[Conversation] ([ResolvedByUserID]);

-- Index for foreign key TypeID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_TypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_TypeID ON [${flyway:defaultSchema}].[Conversation] ([TypeID]);

-- Index for foreign key ParentID in table Conversation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Conversation_ParentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Conversation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ParentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Conversation_ParentID ON [${flyway:defaultSchema}].[Conversation] ([ParentID]);

/* Hierarchy Metadata Function SQL for MJ: Conversations.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: fnConversationParentID_GetHierarchyMeta
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [Conversation].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnConversationParentID_GetHierarchyMeta]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetHierarchyMeta];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetHierarchyMeta]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [Depth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[Depth] < 100
    )
    SELECT TOP 1
        a.[ID] AS [RootID],
        a.[Depth] AS [Depth],
        a.[Path] AS [Path],
        CAST(CASE WHEN ch.[ChildCount] > 0 THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        ch.[ChildCount] AS [ChildCount]
    FROM
        CTE_Ancestors a
    OUTER APPLY (
        SELECT COUNT(1) AS [ChildCount]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [ParentID] = @RecordID
    ) ch
    WHERE
        a.[ParentID] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO

/* Descendants Traversal Function SQL for MJ: Conversations.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: fnConversationParentID_GetDescendants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [Conversation].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnConversationParentID_GetDescendants]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetDescendants];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetDescendants]
(
    @RootID uniqueidentifier,
    @MaxDepth INT = NULL
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Descendants AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [RelativeDepth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation]
        WHERE
            [ID] = @RootID

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation] c
        INNER JOIN
            CTE_Descendants p ON c.[ParentID] = p.[ID]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[ID] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Conversation] WHERE [ParentID] = d.[ID]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${flyway:defaultSchema}].[Conversation] WHERE [ParentID] = d.[ID]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO

/* Ancestors Traversal Function SQL for MJ: Conversations.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: fnConversationParentID_GetAncestors
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [Conversation].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnConversationParentID_GetAncestors]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetAncestors];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetAncestors]
(
    @RecordID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [LevelUp],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Conversation] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[LevelUp] < 100
    )
    SELECT
        a.[ID] AS [ID],
        a.[LevelUp],
        a.[Path]
    FROM
        CTE_Ancestors a
);
GO

/* Root ID Function SQL for MJ: Conversations.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Conversations
-- Item: fnConversationParentID_GetRootID
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [Conversation].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnConversationParentID_GetRootID]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetRootID];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnConversationParentID_GetRootID]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_RootParent AS (
        SELECT
            [ID],
            [ParentID],
            [ID] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[Conversation]
        WHERE
            [ID] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            c.[ID] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[Conversation] c
        INNER JOIN
            CTE_RootParent p ON c.[ID] = p.[ParentID]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [ParentID] IS NULL
    ORDER BY
        [RootParentID]
);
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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] TO [cdp_UI];

/* spCreate Permissions for MJ: Conversations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateConversation] FROM [cdp_UI]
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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];

/* spDelete Permissions for MJ: Conversations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteConversation] TO [cdp_UI];

/* Base View SQL for MJ: Field Suggestions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Field Suggestions
-- Item: vwFieldSuggestions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Field Suggestions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  FieldSuggestion
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwFieldSuggestions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwFieldSuggestions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwFieldSuggestions]
AS
SELECT
    f.*,
    __mj_isa_p1.[CommentTypeID],
    __mj_isa_p2.[UserID],
    __mj_isa_p2.[ExternalID],
    __mj_isa_p2.[Name],
    __mj_isa_p2.[Description],
    __mj_isa_p2.[IsArchived],
    __mj_isa_p2.[LinkedEntityID],
    __mj_isa_p2.[LinkedRecordID],
    __mj_isa_p2.[DataContextID],
    __mj_isa_p2.[Status],
    __mj_isa_p2.[EnvironmentID],
    __mj_isa_p2.[ProjectID],
    __mj_isa_p2.[IsPinned],
    __mj_isa_p2.[TestRunID],
    __mj_isa_p2.[ApplicationScope],
    __mj_isa_p2.[ApplicationID],
    __mj_isa_p2.[DefaultAgentID],
    __mj_isa_p2.[AdditionalData],
    __mj_isa_p2.[RecordingFileID],
    __mj_isa_p2.[EgressID],
    __mj_isa_p2.[VisitorKey],
    __mj_isa_p2.[LastConversationID],
    __mj_isa_p2.[AnchorType],
    __mj_isa_p2.[AnchorKey],
    __mj_isa_p2.[AnchorMetadata],
    __mj_isa_p2.[IsResolved],
    __mj_isa_p2.[ResolvedByUserID],
    __mj_isa_p2.[ResolvedAt],
    __mj_isa_p2.[TypeID],
    __mj_isa_p2.[ParentID],
    __mj_isa_p2.[LinkedRecordUUID],
    MJAIPromptRun_AIPromptRunID.[RunName] AS [AIPromptRun],
    MJEntity_EvidenceEntityID.[Name] AS [EvidenceEntity],
    MJUser_AppliedByUserID.[Name] AS [AppliedByUser],
    MJUser_UndoneByUserID.[Name] AS [UndoneByUser]
FROM
    [${flyway:defaultSchema}].[FieldSuggestion] AS f
INNER JOIN
    [${flyway:defaultSchema}].[Comment] AS __mj_isa_p1
  ON
    [f].[ID] = __mj_isa_p1.[ID]
INNER JOIN
    [${flyway:defaultSchema}].[Conversation] AS __mj_isa_p2
  ON
    [__mj_isa_p1].[ID] = __mj_isa_p2.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPromptRun] AS MJAIPromptRun_AIPromptRunID
  ON
    [f].[AIPromptRunID] = MJAIPromptRun_AIPromptRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EvidenceEntityID
  ON
    [f].[EvidenceEntityID] = MJEntity_EvidenceEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_AppliedByUserID
  ON
    [f].[AppliedByUserID] = MJUser_AppliedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UndoneByUserID
  ON
    [f].[UndoneByUserID] = MJUser_UndoneByUserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Field Suggestions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Field Suggestions
-- Item: Permissions for vwFieldSuggestions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwFieldSuggestions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Field Suggestions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Field Suggestions
-- Item: spCreateFieldSuggestion
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR FieldSuggestion
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateFieldSuggestion]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateFieldSuggestion];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateFieldSuggestion]
    @ID uniqueidentifier = NULL,
    @SuggestedValue_Clear bit = 0,
    @SuggestedValue nvarchar(MAX) = NULL,
    @Confidence_Clear bit = 0,
    @Confidence decimal(5, 4) = NULL,
    @Source nvarchar(20) = NULL,
    @Outcome_Clear bit = 0,
    @Outcome nvarchar(20) = NULL,
    @AIPromptRunID_Clear bit = 0,
    @AIPromptRunID uniqueidentifier = NULL,
    @SuggestionGroupID_Clear bit = 0,
    @SuggestionGroupID uniqueidentifier = NULL,
    @EvidenceEntityID_Clear bit = 0,
    @EvidenceEntityID uniqueidentifier = NULL,
    @EvidenceRecordID_Clear bit = 0,
    @EvidenceRecordID nvarchar(450) = NULL,
    @EvidencePassageRef_Clear bit = 0,
    @EvidencePassageRef nvarchar(500) = NULL,
    @PreviousValue_Clear bit = 0,
    @PreviousValue nvarchar(MAX) = NULL,
    @AppliedAt_Clear bit = 0,
    @AppliedAt datetimeoffset = NULL,
    @AppliedByUserID_Clear bit = 0,
    @AppliedByUserID uniqueidentifier = NULL,
    @UndoneAt_Clear bit = 0,
    @UndoneAt datetimeoffset = NULL,
    @UndoneByUserID_Clear bit = 0,
    @UndoneByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @ActualID UNIQUEIDENTIFIER = ISNULL(@ID, NEWID())
    INSERT INTO
    [${flyway:defaultSchema}].[FieldSuggestion]
        (
            [SuggestedValue],
                [Confidence],
                [Source],
                [Outcome],
                [AIPromptRunID],
                [SuggestionGroupID],
                [EvidenceEntityID],
                [EvidenceRecordID],
                [EvidencePassageRef],
                [PreviousValue],
                [AppliedAt],
                [AppliedByUserID],
                [UndoneAt],
                [UndoneByUserID],
                [ID]
        )
    VALUES
        (
            CASE WHEN @SuggestedValue_Clear = 1 THEN NULL ELSE ISNULL(@SuggestedValue, NULL) END,
                CASE WHEN @Confidence_Clear = 1 THEN NULL ELSE ISNULL(@Confidence, NULL) END,
                ISNULL(@Source, 'Agent'),
                CASE WHEN @Outcome_Clear = 1 THEN NULL ELSE ISNULL(@Outcome, NULL) END,
                CASE WHEN @AIPromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@AIPromptRunID, NULL) END,
                CASE WHEN @SuggestionGroupID_Clear = 1 THEN NULL ELSE ISNULL(@SuggestionGroupID, NULL) END,
                CASE WHEN @EvidenceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceEntityID, NULL) END,
                CASE WHEN @EvidenceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceRecordID, NULL) END,
                CASE WHEN @EvidencePassageRef_Clear = 1 THEN NULL ELSE ISNULL(@EvidencePassageRef, NULL) END,
                CASE WHEN @PreviousValue_Clear = 1 THEN NULL ELSE ISNULL(@PreviousValue, NULL) END,
                CASE WHEN @AppliedAt_Clear = 1 THEN NULL ELSE ISNULL(@AppliedAt, NULL) END,
                CASE WHEN @AppliedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AppliedByUserID, NULL) END,
                CASE WHEN @UndoneAt_Clear = 1 THEN NULL ELSE ISNULL(@UndoneAt, NULL) END,
                CASE WHEN @UndoneByUserID_Clear = 1 THEN NULL ELSE ISNULL(@UndoneByUserID, NULL) END,
                @ActualID
        )
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwFieldSuggestions] WHERE [ID] = @ActualID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] TO [cdp_UI];

/* spCreate Permissions for MJ: Field Suggestions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFieldSuggestion] TO [cdp_UI];

/* spUpdate SQL for MJ: Field Suggestions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Field Suggestions
-- Item: spUpdateFieldSuggestion
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR FieldSuggestion
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateFieldSuggestion]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateFieldSuggestion];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateFieldSuggestion]
    @ID uniqueidentifier,
    @SuggestedValue_Clear bit = 0,
    @SuggestedValue nvarchar(MAX) = NULL,
    @Confidence_Clear bit = 0,
    @Confidence decimal(5, 4) = NULL,
    @Source nvarchar(20) = NULL,
    @Outcome_Clear bit = 0,
    @Outcome nvarchar(20) = NULL,
    @AIPromptRunID_Clear bit = 0,
    @AIPromptRunID uniqueidentifier = NULL,
    @SuggestionGroupID_Clear bit = 0,
    @SuggestionGroupID uniqueidentifier = NULL,
    @EvidenceEntityID_Clear bit = 0,
    @EvidenceEntityID uniqueidentifier = NULL,
    @EvidenceRecordID_Clear bit = 0,
    @EvidenceRecordID nvarchar(450) = NULL,
    @EvidencePassageRef_Clear bit = 0,
    @EvidencePassageRef nvarchar(500) = NULL,
    @PreviousValue_Clear bit = 0,
    @PreviousValue nvarchar(MAX) = NULL,
    @AppliedAt_Clear bit = 0,
    @AppliedAt datetimeoffset = NULL,
    @AppliedByUserID_Clear bit = 0,
    @AppliedByUserID uniqueidentifier = NULL,
    @UndoneAt_Clear bit = 0,
    @UndoneAt datetimeoffset = NULL,
    @UndoneByUserID_Clear bit = 0,
    @UndoneByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[FieldSuggestion]
    SET
        [SuggestedValue] = CASE WHEN @SuggestedValue_Clear = 1 THEN NULL ELSE ISNULL(@SuggestedValue, [SuggestedValue]) END,
        [Confidence] = CASE WHEN @Confidence_Clear = 1 THEN NULL ELSE ISNULL(@Confidence, [Confidence]) END,
        [Source] = ISNULL(@Source, [Source]),
        [Outcome] = CASE WHEN @Outcome_Clear = 1 THEN NULL ELSE ISNULL(@Outcome, [Outcome]) END,
        [AIPromptRunID] = CASE WHEN @AIPromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@AIPromptRunID, [AIPromptRunID]) END,
        [SuggestionGroupID] = CASE WHEN @SuggestionGroupID_Clear = 1 THEN NULL ELSE ISNULL(@SuggestionGroupID, [SuggestionGroupID]) END,
        [EvidenceEntityID] = CASE WHEN @EvidenceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceEntityID, [EvidenceEntityID]) END,
        [EvidenceRecordID] = CASE WHEN @EvidenceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceRecordID, [EvidenceRecordID]) END,
        [EvidencePassageRef] = CASE WHEN @EvidencePassageRef_Clear = 1 THEN NULL ELSE ISNULL(@EvidencePassageRef, [EvidencePassageRef]) END,
        [PreviousValue] = CASE WHEN @PreviousValue_Clear = 1 THEN NULL ELSE ISNULL(@PreviousValue, [PreviousValue]) END,
        [AppliedAt] = CASE WHEN @AppliedAt_Clear = 1 THEN NULL ELSE ISNULL(@AppliedAt, [AppliedAt]) END,
        [AppliedByUserID] = CASE WHEN @AppliedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AppliedByUserID, [AppliedByUserID]) END,
        [UndoneAt] = CASE WHEN @UndoneAt_Clear = 1 THEN NULL ELSE ISNULL(@UndoneAt, [UndoneAt]) END,
        [UndoneByUserID] = CASE WHEN @UndoneByUserID_Clear = 1 THEN NULL ELSE ISNULL(@UndoneByUserID, [UndoneByUserID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwFieldSuggestions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwFieldSuggestions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the FieldSuggestion table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateFieldSuggestion]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateFieldSuggestion];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateFieldSuggestion
ON [${flyway:defaultSchema}].[FieldSuggestion]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[FieldSuggestion]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[FieldSuggestion] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Field Suggestions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFieldSuggestion] TO [cdp_UI];

/* spDelete SQL for MJ: Field Suggestions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Field Suggestions
-- Item: spDeleteFieldSuggestion
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR FieldSuggestion
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteFieldSuggestion]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteFieldSuggestion];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteFieldSuggestion]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[FieldSuggestion]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Field Suggestions */;

/* Index for Foreign Keys for FileEntityRecordLink */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key FileID in table FileEntityRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_FileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'FileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_FileEntityRecordLink_FileID ON [${flyway:defaultSchema}].[FileEntityRecordLink] ([FileID]);

-- Index for foreign key EntityID in table FileEntityRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_FileEntityRecordLink_EntityID ON [${flyway:defaultSchema}].[FileEntityRecordLink] ([EntityID]);

-- Index for foreign key RecordID in table FileEntityRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_RecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[FileEntityRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_FileEntityRecordLink_RecordID ON [${flyway:defaultSchema}].[FileEntityRecordLink] ([RecordID]);

/* Base View SQL for MJ: File Entity Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: vwFileEntityRecordLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: File Entity Record Links
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  FileEntityRecordLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwFileEntityRecordLinks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwFileEntityRecordLinks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwFileEntityRecordLinks]
AS
SELECT
    f.*,
    MJFile_FileID.[Name] AS [File],
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[FileEntityRecordLink] AS f
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_FileID
  ON
    [f].[FileID] = MJFile_FileID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [f].[EntityID] = MJEntity_EntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: File Entity Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: Permissions for vwFileEntityRecordLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwFileEntityRecordLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: File Entity Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: spCreateFileEntityRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR FileEntityRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateFileEntityRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateFileEntityRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateFileEntityRecordLink]
    @ID uniqueidentifier = NULL,
    @FileID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(750)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[FileEntityRecordLink]
            (
                [ID],
                [FileID],
                [EntityID],
                [RecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @FileID,
                @EntityID,
                @RecordID
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[FileEntityRecordLink]
            (
                [FileID],
                [EntityID],
                [RecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @FileID,
                @EntityID,
                @RecordID
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwFileEntityRecordLinks] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: File Entity Record Links */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: File Entity Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: spUpdateFileEntityRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR FileEntityRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateFileEntityRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink]
    @ID uniqueidentifier,
    @FileID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(750) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[FileEntityRecordLink]
    SET
        [FileID] = ISNULL(@FileID, [FileID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwFileEntityRecordLinks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwFileEntityRecordLinks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the FileEntityRecordLink table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateFileEntityRecordLink]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateFileEntityRecordLink];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateFileEntityRecordLink
ON [${flyway:defaultSchema}].[FileEntityRecordLink]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[FileEntityRecordLink]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[FileEntityRecordLink] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: File Entity Record Links */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: File Entity Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: File Entity Record Links
-- Item: spDeleteFileEntityRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR FileEntityRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteFileEntityRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[FileEntityRecordLink]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: File Entity Record Links */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteFileEntityRecordLink] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for RecordArtifact */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table RecordArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordArtifact_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordArtifact_EntityID ON [${flyway:defaultSchema}].[RecordArtifact] ([EntityID]);

-- Index for foreign key RecordID in table RecordArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordArtifact_RecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordArtifact_RecordID ON [${flyway:defaultSchema}].[RecordArtifact] ([RecordID]);

-- Index for foreign key ArtifactID in table RecordArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordArtifact_ArtifactID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ArtifactID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordArtifact_ArtifactID ON [${flyway:defaultSchema}].[RecordArtifact] ([ArtifactID]);

-- Index for foreign key PinnedArtifactVersionID in table RecordArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordArtifact_PinnedArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PinnedArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordArtifact_PinnedArtifactVersionID ON [${flyway:defaultSchema}].[RecordArtifact] ([PinnedArtifactVersionID]);

-- Index for foreign key LinkedByUserID in table RecordArtifact
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordArtifact_LinkedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordArtifact]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'LinkedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordArtifact_LinkedByUserID ON [${flyway:defaultSchema}].[RecordArtifact] ([LinkedByUserID]);

/* Base View SQL for MJ: Record Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: vwRecordArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Artifacts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RecordArtifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRecordArtifacts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRecordArtifacts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRecordArtifacts]
AS
SELECT
    r.*,
    MJEntity_EntityID.[Name] AS [Entity],
    MJArtifact_ArtifactID.[Name] AS [Artifact],
    MJArtifactVersion_PinnedArtifactVersionID.[Name] AS [PinnedArtifactVersion],
    MJUser_LinkedByUserID.[Name] AS [LinkedByUser]
FROM
    [${flyway:defaultSchema}].[RecordArtifact] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Artifact] AS MJArtifact_ArtifactID
  ON
    [r].[ArtifactID] = MJArtifact_ArtifactID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_PinnedArtifactVersionID
  ON
    [r].[PinnedArtifactVersionID] = MJArtifactVersion_PinnedArtifactVersionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_LinkedByUserID
  ON
    [r].[LinkedByUserID] = MJUser_LinkedByUserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Record Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: Permissions for vwRecordArtifacts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRecordArtifacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Record Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: spCreateRecordArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RecordArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRecordArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRecordArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRecordArtifact]
    @ID uniqueidentifier = NULL,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(700),
    @ArtifactID uniqueidentifier,
    @PinnedArtifactVersionID_Clear bit = 0,
    @PinnedArtifactVersionID uniqueidentifier = NULL,
    @Role nvarchar(100) = NULL,
    @Sequence int = NULL,
    @ContextDescription_Clear bit = 0,
    @ContextDescription nvarchar(MAX) = NULL,
    @LinkedByUserID_Clear bit = 0,
    @LinkedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RecordArtifact]
            (
                [ID],
                [EntityID],
                [RecordID],
                [ArtifactID],
                [PinnedArtifactVersionID],
                [Role],
                [Sequence],
                [ContextDescription],
                [LinkedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityID,
                @RecordID,
                @ArtifactID,
                CASE WHEN @PinnedArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@PinnedArtifactVersionID, NULL) END,
                ISNULL(@Role, 'General'),
                ISNULL(@Sequence, 0),
                CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, NULL) END,
                CASE WHEN @LinkedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedByUserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RecordArtifact]
            (
                [EntityID],
                [RecordID],
                [ArtifactID],
                [PinnedArtifactVersionID],
                [Role],
                [Sequence],
                [ContextDescription],
                [LinkedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityID,
                @RecordID,
                @ArtifactID,
                CASE WHEN @PinnedArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@PinnedArtifactVersionID, NULL) END,
                ISNULL(@Role, 'General'),
                ISNULL(@Sequence, 0),
                CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, NULL) END,
                CASE WHEN @LinkedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedByUserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwRecordArtifacts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Record Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRecordArtifact] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Record Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: spUpdateRecordArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RecordArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRecordArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRecordArtifact]
    @ID uniqueidentifier,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(700) = NULL,
    @ArtifactID uniqueidentifier = NULL,
    @PinnedArtifactVersionID_Clear bit = 0,
    @PinnedArtifactVersionID uniqueidentifier = NULL,
    @Role nvarchar(100) = NULL,
    @Sequence int = NULL,
    @ContextDescription_Clear bit = 0,
    @ContextDescription nvarchar(MAX) = NULL,
    @LinkedByUserID_Clear bit = 0,
    @LinkedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RecordArtifact]
    SET
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [ArtifactID] = ISNULL(@ArtifactID, [ArtifactID]),
        [PinnedArtifactVersionID] = CASE WHEN @PinnedArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@PinnedArtifactVersionID, [PinnedArtifactVersionID]) END,
        [Role] = ISNULL(@Role, [Role]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [ContextDescription] = CASE WHEN @ContextDescription_Clear = 1 THEN NULL ELSE ISNULL(@ContextDescription, [ContextDescription]) END,
        [LinkedByUserID] = CASE WHEN @LinkedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedByUserID, [LinkedByUserID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRecordArtifacts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRecordArtifacts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordArtifact table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRecordArtifact]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRecordArtifact];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateRecordArtifact
ON [${flyway:defaultSchema}].[RecordArtifact]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[RecordArtifact]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[RecordArtifact] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Record Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRecordArtifact] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Record Artifacts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Artifacts
-- Item: spDeleteRecordArtifact
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RecordArtifact
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRecordArtifact]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordArtifact];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRecordArtifact]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RecordArtifact]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Record Artifacts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRecordArtifact] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Agents */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agents
-- Item: spDeleteAIAgent
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgent
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgent]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgent];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgent]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentAction using cursor to call spUpdateAIAgentAction
    DECLARE @MJAIAgentActions_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_ActionID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_Status nvarchar(15)
    DECLARE @MJAIAgentActions_AgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgentActions_AgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgentActions_AgentID_ResultExpirationTurns int
    DECLARE @MJAIAgentActions_AgentID_ResultExpirationMode nvarchar(20)
    DECLARE @MJAIAgentActions_AgentID_CompactMode nvarchar(20)
    DECLARE @MJAIAgentActions_AgentID_CompactLength int
    DECLARE @MJAIAgentActions_AgentID_CompactPromptID uniqueidentifier
    DECLARE @MJAIAgentActions_AgentID_DeclareAsNativeTool bit
    DECLARE cascade_update_MJAIAgentActions_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ActionID], [Status], [MinExecutionsPerRun], [MaxExecutionsPerRun], [ResultExpirationTurns], [ResultExpirationMode], [CompactMode], [CompactLength], [CompactPromptID], [DeclareAsNativeTool]
        FROM [${flyway:defaultSchema}].[AIAgentAction]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentActions_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentActions_AgentID_cursor INTO @MJAIAgentActions_AgentIDID, @MJAIAgentActions_AgentID_AgentID, @MJAIAgentActions_AgentID_ActionID, @MJAIAgentActions_AgentID_Status, @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @MJAIAgentActions_AgentID_ResultExpirationTurns, @MJAIAgentActions_AgentID_ResultExpirationMode, @MJAIAgentActions_AgentID_CompactMode, @MJAIAgentActions_AgentID_CompactLength, @MJAIAgentActions_AgentID_CompactPromptID, @MJAIAgentActions_AgentID_DeclareAsNativeTool

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentActions_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentAction] @ID = @MJAIAgentActions_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentActions_AgentID_AgentID, @ActionID = @MJAIAgentActions_AgentID_ActionID, @Status = @MJAIAgentActions_AgentID_Status, @MinExecutionsPerRun = @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @ResultExpirationTurns = @MJAIAgentActions_AgentID_ResultExpirationTurns, @ResultExpirationMode = @MJAIAgentActions_AgentID_ResultExpirationMode, @CompactMode = @MJAIAgentActions_AgentID_CompactMode, @CompactLength = @MJAIAgentActions_AgentID_CompactLength, @CompactPromptID = @MJAIAgentActions_AgentID_CompactPromptID, @DeclareAsNativeTool = @MJAIAgentActions_AgentID_DeclareAsNativeTool

        FETCH NEXT FROM cascade_update_MJAIAgentActions_AgentID_cursor INTO @MJAIAgentActions_AgentIDID, @MJAIAgentActions_AgentID_AgentID, @MJAIAgentActions_AgentID_ActionID, @MJAIAgentActions_AgentID_Status, @MJAIAgentActions_AgentID_MinExecutionsPerRun, @MJAIAgentActions_AgentID_MaxExecutionsPerRun, @MJAIAgentActions_AgentID_ResultExpirationTurns, @MJAIAgentActions_AgentID_ResultExpirationMode, @MJAIAgentActions_AgentID_CompactMode, @MJAIAgentActions_AgentID_CompactLength, @MJAIAgentActions_AgentID_CompactPromptID, @MJAIAgentActions_AgentID_DeclareAsNativeTool
    END

    CLOSE cascade_update_MJAIAgentActions_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentActions_AgentID_cursor
    
    -- Cascade delete from AIAgentArtifactType using cursor to call spDeleteAIAgentArtifactType
    DECLARE @MJAIAgentArtifactTypes_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentArtifactType]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor INTO @MJAIAgentArtifactTypes_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentArtifactType] @ID = @MJAIAgentArtifactTypes_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor INTO @MJAIAgentArtifactTypes_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentArtifactTypes_AgentID_cursor
    
    -- Cascade delete from AIAgentClientTool using cursor to call spDeleteAIAgentClientTool
    DECLARE @MJAIAgentClientTools_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentClientTools_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentClientTool]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentClientTools_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentClientTools_AgentID_cursor INTO @MJAIAgentClientTools_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentClientTool] @ID = @MJAIAgentClientTools_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentClientTools_AgentID_cursor INTO @MJAIAgentClientTools_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentClientTools_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentClientTools_AgentID_cursor
    
    -- Cascade delete from AIAgentCoAgent using cursor to call spDeleteAIAgentCoAgent
    DECLARE @MJAIAgentCoAgents_CoAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentCoAgent]
        WHERE [CoAgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor INTO @MJAIAgentCoAgents_CoAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentCoAgent] @ID = @MJAIAgentCoAgents_CoAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor INTO @MJAIAgentCoAgents_CoAgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentCoAgents_CoAgentID_cursor
    
    -- Cascade update on AIAgentCoAgent using cursor to call spUpdateAIAgentCoAgent
    DECLARE @MJAIAgentCoAgents_TargetAgentIDID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_CoAgentID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_TargetAgentID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID uniqueidentifier
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Type nvarchar(30)
    DECLARE @MJAIAgentCoAgents_TargetAgentID_IsDefault bit
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Sequence int
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Status nvarchar(20)
    DECLARE @MJAIAgentCoAgents_TargetAgentID_Configuration nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor CURSOR FOR
        SELECT [ID], [CoAgentID], [TargetAgentID], [TargetAgentTypeID], [Type], [IsDefault], [Sequence], [Status], [Configuration]
        FROM [${flyway:defaultSchema}].[AIAgentCoAgent]
        WHERE [TargetAgentID] = @ID

    OPEN cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor INTO @MJAIAgentCoAgents_TargetAgentIDID, @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @MJAIAgentCoAgents_TargetAgentID_Type, @MJAIAgentCoAgents_TargetAgentID_IsDefault, @MJAIAgentCoAgents_TargetAgentID_Sequence, @MJAIAgentCoAgents_TargetAgentID_Status, @MJAIAgentCoAgents_TargetAgentID_Configuration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentCoAgents_TargetAgentID_TargetAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentCoAgent] @ID = @MJAIAgentCoAgents_TargetAgentIDID, @CoAgentID = @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @TargetAgentID_Clear = 1, @TargetAgentID = @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @TargetAgentTypeID = @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @Type = @MJAIAgentCoAgents_TargetAgentID_Type, @IsDefault = @MJAIAgentCoAgents_TargetAgentID_IsDefault, @Sequence = @MJAIAgentCoAgents_TargetAgentID_Sequence, @Status = @MJAIAgentCoAgents_TargetAgentID_Status, @Configuration = @MJAIAgentCoAgents_TargetAgentID_Configuration

        FETCH NEXT FROM cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor INTO @MJAIAgentCoAgents_TargetAgentIDID, @MJAIAgentCoAgents_TargetAgentID_CoAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentID, @MJAIAgentCoAgents_TargetAgentID_TargetAgentTypeID, @MJAIAgentCoAgents_TargetAgentID_Type, @MJAIAgentCoAgents_TargetAgentID_IsDefault, @MJAIAgentCoAgents_TargetAgentID_Sequence, @MJAIAgentCoAgents_TargetAgentID_Status, @MJAIAgentCoAgents_TargetAgentID_Configuration
    END

    CLOSE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentCoAgents_TargetAgentID_cursor
    
    -- Cascade delete from AIAgentConfiguration using cursor to call spDeleteAIAgentConfiguration
    DECLARE @MJAIAgentConfigurations_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentConfigurations_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentConfiguration]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentConfigurations_AgentID_cursor INTO @MJAIAgentConfigurations_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentConfiguration] @ID = @MJAIAgentConfigurations_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentConfigurations_AgentID_cursor INTO @MJAIAgentConfigurations_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentConfigurations_AgentID_cursor
    
    -- Cascade delete from AIAgentCredential using cursor to call spDeleteAIAgentCredential
    DECLARE @MJAIAgentCredentials_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentCredentials_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentCredential]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentCredentials_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentCredentials_AgentID_cursor INTO @MJAIAgentCredentials_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentCredential] @ID = @MJAIAgentCredentials_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentCredentials_AgentID_cursor INTO @MJAIAgentCredentials_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentCredentials_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentCredentials_AgentID_cursor
    
    -- Cascade delete from AIAgentDataSource using cursor to call spDeleteAIAgentDataSource
    DECLARE @MJAIAgentDataSources_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentDataSources_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentDataSource]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentDataSources_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentDataSources_AgentID_cursor INTO @MJAIAgentDataSources_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentDataSource] @ID = @MJAIAgentDataSources_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentDataSources_AgentID_cursor INTO @MJAIAgentDataSources_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentDataSources_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentDataSources_AgentID_cursor
    
    -- Cascade delete from AIAgentExample using cursor to call spDeleteAIAgentExample
    DECLARE @MJAIAgentExamples_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentExamples_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentExamples_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentExamples_AgentID_cursor INTO @MJAIAgentExamples_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentExample] @ID = @MJAIAgentExamples_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentExamples_AgentID_cursor INTO @MJAIAgentExamples_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentExamples_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentExamples_AgentID_cursor
    
    -- Cascade update on AIAgentLearningCycleProposal using cursor to call spUpdateAIAgentLearningCycleProposal
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_UserID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID nvarchar(450)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Title nvarchar(255)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Claim nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash nvarchar(64)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier bit
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed bit
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey nvarchar(200)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect decimal(6, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric nvarchar(100)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence decimal(5, 4)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_Status nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID nvarchar(450)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount int
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState nvarchar(20)
    DECLARE @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor CURSOR FOR
        SELECT [ID], [LearningCycleID], [TargetAgentID], [CompanyID], [UserID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ProposalType], [SamplerStrategy], [Title], [Claim], [TestablePrediction], [ProposedPayload], [ClaimHash], [SourceTrustCeiling], [DistinctUserCount], [GeneratorMetadata], [CrossModelAgreementCount], [IsSingleModelOutlier], [GateProbability], [FalsifierVerdict], [FalsifierCritique], [VerificationMethod], [ReplayTrialsCount], [ReplayWinsCount], [ReplayLossesCount], [ReplayWinDelta], [QueryCheckPassed], [VerificationEvidence], [ProblemKey], [ProblemSummary], [Rationale], [PredictedEffect], [ObservedEffect], [EffectMetric], [EvaluationContext], [SupersedesProposalID], [ImpactLevel], [ImpactInputs], [ConfidenceScore], [ConfidenceInputs], [PromotionRoute], [ReviewByDate], [ReviewBrief], [ProposingModelID], [AIReviewerModelID], [AIReviewerDecision], [AIReviewerRationale], [AIReviewerConfidence], [AIReviewedAt], [HumanOverruleReason], [Status], [ApprovalRequestID], [AppliedNoteID], [AppliedSkillID], [AppliedGraphConceptID], [AppliedGraphEdgeID], [AppliedEntityID], [AppliedRecordID], [AppliedAt], [AIReviewAttemptCount], [AIReviewState], [AIReviewLastError]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [TargetAgentID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor INTO @MJAIAgentLearningCycleProposals_TargetAgentIDID, @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycleProposal] @ID = @MJAIAgentLearningCycleProposals_TargetAgentIDID, @LearningCycleID = @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @TargetAgentID_Clear = 1, @TargetAgentID = @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @CompanyID = @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @UserID = @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @PrimaryScopeEntityID = @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @ProposalType = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @SamplerStrategy = @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @Title = @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @Claim = @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @TestablePrediction = @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @ProposedPayload = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @ClaimHash = @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @SourceTrustCeiling = @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @DistinctUserCount = @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @GeneratorMetadata = @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @CrossModelAgreementCount = @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @IsSingleModelOutlier = @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @GateProbability = @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @FalsifierVerdict = @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @FalsifierCritique = @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @VerificationMethod = @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @ReplayTrialsCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @ReplayWinsCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @ReplayLossesCount = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @ReplayWinDelta = @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @QueryCheckPassed = @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @VerificationEvidence = @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @ProblemKey = @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @ProblemSummary = @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @Rationale = @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @PredictedEffect = @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @ObservedEffect = @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @EffectMetric = @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @EvaluationContext = @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @SupersedesProposalID = @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @ImpactLevel = @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @ImpactInputs = @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @ConfidenceScore = @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @ConfidenceInputs = @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @PromotionRoute = @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @ReviewByDate = @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @ReviewBrief = @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @ProposingModelID = @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @AIReviewerModelID = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @AIReviewerDecision = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @AIReviewerRationale = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @AIReviewerConfidence = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @AIReviewedAt = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @HumanOverruleReason = @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @Status = @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @ApprovalRequestID = @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @AppliedNoteID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @AppliedSkillID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @AppliedGraphConceptID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @AppliedGraphEdgeID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @AppliedEntityID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @AppliedRecordID = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @AppliedAt = @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @AIReviewAttemptCount = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @AIReviewState = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @AIReviewLastError = @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor INTO @MJAIAgentLearningCycleProposals_TargetAgentIDID, @MJAIAgentLearningCycleProposals_TargetAgentID_LearningCycleID, @MJAIAgentLearningCycleProposals_TargetAgentID_TargetAgentID, @MJAIAgentLearningCycleProposals_TargetAgentID_CompanyID, @MJAIAgentLearningCycleProposals_TargetAgentID_UserID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_PrimaryScopeRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_SecondaryScopes, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposalType, @MJAIAgentLearningCycleProposals_TargetAgentID_SamplerStrategy, @MJAIAgentLearningCycleProposals_TargetAgentID_Title, @MJAIAgentLearningCycleProposals_TargetAgentID_Claim, @MJAIAgentLearningCycleProposals_TargetAgentID_TestablePrediction, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposedPayload, @MJAIAgentLearningCycleProposals_TargetAgentID_ClaimHash, @MJAIAgentLearningCycleProposals_TargetAgentID_SourceTrustCeiling, @MJAIAgentLearningCycleProposals_TargetAgentID_DistinctUserCount, @MJAIAgentLearningCycleProposals_TargetAgentID_GeneratorMetadata, @MJAIAgentLearningCycleProposals_TargetAgentID_CrossModelAgreementCount, @MJAIAgentLearningCycleProposals_TargetAgentID_IsSingleModelOutlier, @MJAIAgentLearningCycleProposals_TargetAgentID_GateProbability, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierVerdict, @MJAIAgentLearningCycleProposals_TargetAgentID_FalsifierCritique, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationMethod, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayTrialsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinsCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayLossesCount, @MJAIAgentLearningCycleProposals_TargetAgentID_ReplayWinDelta, @MJAIAgentLearningCycleProposals_TargetAgentID_QueryCheckPassed, @MJAIAgentLearningCycleProposals_TargetAgentID_VerificationEvidence, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemKey, @MJAIAgentLearningCycleProposals_TargetAgentID_ProblemSummary, @MJAIAgentLearningCycleProposals_TargetAgentID_Rationale, @MJAIAgentLearningCycleProposals_TargetAgentID_PredictedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_ObservedEffect, @MJAIAgentLearningCycleProposals_TargetAgentID_EffectMetric, @MJAIAgentLearningCycleProposals_TargetAgentID_EvaluationContext, @MJAIAgentLearningCycleProposals_TargetAgentID_SupersedesProposalID, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactLevel, @MJAIAgentLearningCycleProposals_TargetAgentID_ImpactInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceScore, @MJAIAgentLearningCycleProposals_TargetAgentID_ConfidenceInputs, @MJAIAgentLearningCycleProposals_TargetAgentID_PromotionRoute, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewByDate, @MJAIAgentLearningCycleProposals_TargetAgentID_ReviewBrief, @MJAIAgentLearningCycleProposals_TargetAgentID_ProposingModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerModelID, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerDecision, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerRationale, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewerConfidence, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_HumanOverruleReason, @MJAIAgentLearningCycleProposals_TargetAgentID_Status, @MJAIAgentLearningCycleProposals_TargetAgentID_ApprovalRequestID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedNoteID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedSkillID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphConceptID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedGraphEdgeID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedEntityID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedRecordID, @MJAIAgentLearningCycleProposals_TargetAgentID_AppliedAt, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewAttemptCount, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewState, @MJAIAgentLearningCycleProposals_TargetAgentID_AIReviewLastError
    END

    CLOSE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycleProposals_TargetAgentID_cursor
    
    -- Cascade delete from AIAgentLearningCycle using cursor to call spDeleteAIAgentLearningCycle
    DECLARE @MJAIAgentLearningCycles_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycle]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentLearningCycles_AgentID_cursor INTO @MJAIAgentLearningCycles_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentLearningCycle] @ID = @MJAIAgentLearningCycles_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentLearningCycles_AgentID_cursor INTO @MJAIAgentLearningCycles_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentLearningCycles_AgentID_cursor
    
    -- Cascade delete from AIAgentModality using cursor to call spDeleteAIAgentModality
    DECLARE @MJAIAgentModalities_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentModalities_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentModality]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentModalities_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentModalities_AgentID_cursor INTO @MJAIAgentModalities_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentModality] @ID = @MJAIAgentModalities_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentModalities_AgentID_cursor INTO @MJAIAgentModalities_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentModalities_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentModalities_AgentID_cursor
    
    -- Cascade update on AIAgentModel using cursor to call spUpdateAIAgentModel
    DECLARE @MJAIAgentModels_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_ModelID uniqueidentifier
    DECLARE @MJAIAgentModels_AgentID_Active bit
    DECLARE @MJAIAgentModels_AgentID_Priority int
    DECLARE cascade_update_MJAIAgentModels_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ModelID], [Active], [Priority]
        FROM [${flyway:defaultSchema}].[AIAgentModel]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentModels_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentModels_AgentID_cursor INTO @MJAIAgentModels_AgentIDID, @MJAIAgentModels_AgentID_AgentID, @MJAIAgentModels_AgentID_ModelID, @MJAIAgentModels_AgentID_Active, @MJAIAgentModels_AgentID_Priority

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentModels_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentModel] @ID = @MJAIAgentModels_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentModels_AgentID_AgentID, @ModelID = @MJAIAgentModels_AgentID_ModelID, @Active = @MJAIAgentModels_AgentID_Active, @Priority = @MJAIAgentModels_AgentID_Priority

        FETCH NEXT FROM cascade_update_MJAIAgentModels_AgentID_cursor INTO @MJAIAgentModels_AgentIDID, @MJAIAgentModels_AgentID_AgentID, @MJAIAgentModels_AgentID_ModelID, @MJAIAgentModels_AgentID_Active, @MJAIAgentModels_AgentID_Priority
    END

    CLOSE cascade_update_MJAIAgentModels_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentModels_AgentID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_AgentIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_AgentID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_AgentID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_AccessCount int
    DECLARE @MJAIAgentNotes_AgentID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_AgentID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_AgentID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_AgentID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_AgentID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_AgentID_IsCanonical bit
    DECLARE @MJAIAgentNotes_AgentID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_AgentID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_AgentID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_AgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIAgentNotes_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_AgentID_cursor INTO @MJAIAgentNotes_AgentIDID, @MJAIAgentNotes_AgentID_AgentID, @MJAIAgentNotes_AgentID_AgentNoteTypeID, @MJAIAgentNotes_AgentID_Note, @MJAIAgentNotes_AgentID_UserID, @MJAIAgentNotes_AgentID_Type, @MJAIAgentNotes_AgentID_IsAutoGenerated, @MJAIAgentNotes_AgentID_Comments, @MJAIAgentNotes_AgentID_Status, @MJAIAgentNotes_AgentID_SourceConversationID, @MJAIAgentNotes_AgentID_SourceConversationDetailID, @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @MJAIAgentNotes_AgentID_CompanyID, @MJAIAgentNotes_AgentID_EmbeddingVector, @MJAIAgentNotes_AgentID_EmbeddingModelID, @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @MJAIAgentNotes_AgentID_SecondaryScopes, @MJAIAgentNotes_AgentID_LastAccessedAt, @MJAIAgentNotes_AgentID_AccessCount, @MJAIAgentNotes_AgentID_ExpiresAt, @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @MJAIAgentNotes_AgentID_ConsolidationCount, @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @MJAIAgentNotes_AgentID_ProtectionTier, @MJAIAgentNotes_AgentID_ImportanceScore, @MJAIAgentNotes_AgentID_AuthorType, @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @MJAIAgentNotes_AgentID_IsCanonical, @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @MJAIAgentNotes_AgentID_CanonApprovedAt, @MJAIAgentNotes_AgentID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_AgentIDID, @AgentID_Clear = 1, @AgentID = @MJAIAgentNotes_AgentID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_AgentID_AgentNoteTypeID, @Note = @MJAIAgentNotes_AgentID_Note, @UserID = @MJAIAgentNotes_AgentID_UserID, @Type = @MJAIAgentNotes_AgentID_Type, @IsAutoGenerated = @MJAIAgentNotes_AgentID_IsAutoGenerated, @Comments = @MJAIAgentNotes_AgentID_Comments, @Status = @MJAIAgentNotes_AgentID_Status, @SourceConversationID = @MJAIAgentNotes_AgentID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentNotes_AgentID_SourceConversationDetailID, @SourceAIAgentRunID = @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_AgentID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_AgentID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_AgentID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_AgentID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_AgentID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_AgentID_AccessCount, @ExpiresAt = @MJAIAgentNotes_AgentID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_AgentID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_AgentID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_AgentID_ImportanceScore, @AuthorType = @MJAIAgentNotes_AgentID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_AgentID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_AgentID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_AgentID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_AgentID_cursor INTO @MJAIAgentNotes_AgentIDID, @MJAIAgentNotes_AgentID_AgentID, @MJAIAgentNotes_AgentID_AgentNoteTypeID, @MJAIAgentNotes_AgentID_Note, @MJAIAgentNotes_AgentID_UserID, @MJAIAgentNotes_AgentID_Type, @MJAIAgentNotes_AgentID_IsAutoGenerated, @MJAIAgentNotes_AgentID_Comments, @MJAIAgentNotes_AgentID_Status, @MJAIAgentNotes_AgentID_SourceConversationID, @MJAIAgentNotes_AgentID_SourceConversationDetailID, @MJAIAgentNotes_AgentID_SourceAIAgentRunID, @MJAIAgentNotes_AgentID_CompanyID, @MJAIAgentNotes_AgentID_EmbeddingVector, @MJAIAgentNotes_AgentID_EmbeddingModelID, @MJAIAgentNotes_AgentID_PrimaryScopeEntityID, @MJAIAgentNotes_AgentID_PrimaryScopeRecordID, @MJAIAgentNotes_AgentID_SecondaryScopes, @MJAIAgentNotes_AgentID_LastAccessedAt, @MJAIAgentNotes_AgentID_AccessCount, @MJAIAgentNotes_AgentID_ExpiresAt, @MJAIAgentNotes_AgentID_ConsolidatedIntoNoteID, @MJAIAgentNotes_AgentID_ConsolidationCount, @MJAIAgentNotes_AgentID_DerivedFromNoteIDs, @MJAIAgentNotes_AgentID_ProtectionTier, @MJAIAgentNotes_AgentID_ImportanceScore, @MJAIAgentNotes_AgentID_AuthorType, @MJAIAgentNotes_AgentID_EmbeddingVectorBinary, @MJAIAgentNotes_AgentID_IsCanonical, @MJAIAgentNotes_AgentID_CanonApprovedByUserID, @MJAIAgentNotes_AgentID_CanonApprovedAt, @MJAIAgentNotes_AgentID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_AgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_AgentID_cursor
    
    -- Cascade delete from AIAgentPermission using cursor to call spDeleteAIAgentPermission
    DECLARE @MJAIAgentPermissions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPermissions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPermission]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPermissions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPermissions_AgentID_cursor INTO @MJAIAgentPermissions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPermission] @ID = @MJAIAgentPermissions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPermissions_AgentID_cursor INTO @MJAIAgentPermissions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPermissions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPermissions_AgentID_cursor
    
    -- Cascade delete from AIAgentPersona using cursor to call spDeleteAIAgentPersona
    DECLARE @MJAIAgentPersonas_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPersonas_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPersona]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPersonas_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPersonas_AgentID_cursor INTO @MJAIAgentPersonas_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPersona] @ID = @MJAIAgentPersonas_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPersonas_AgentID_cursor INTO @MJAIAgentPersonas_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPersonas_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPersonas_AgentID_cursor
    
    -- Cascade delete from AIAgentPrompt using cursor to call spDeleteAIAgentPrompt
    DECLARE @MJAIAgentPrompts_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPrompts_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPrompt]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentPrompts_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_AgentID_cursor INTO @MJAIAgentPrompts_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPrompt] @ID = @MJAIAgentPrompts_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_AgentID_cursor INTO @MJAIAgentPrompts_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPrompts_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPrompts_AgentID_cursor
    
    -- Cascade delete from AIAgentRelationship using cursor to call spDeleteAIAgentRelationship
    DECLARE @MJAIAgentRelationships_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRelationships_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRelationship]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRelationships_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_AgentID_cursor INTO @MJAIAgentRelationships_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRelationship] @ID = @MJAIAgentRelationships_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_AgentID_cursor INTO @MJAIAgentRelationships_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRelationships_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRelationships_AgentID_cursor
    
    -- Cascade delete from AIAgentRelationship using cursor to call spDeleteAIAgentRelationship
    DECLARE @MJAIAgentRelationships_SubAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRelationship]
        WHERE [SubAgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_SubAgentID_cursor INTO @MJAIAgentRelationships_SubAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRelationship] @ID = @MJAIAgentRelationships_SubAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRelationships_SubAgentID_cursor INTO @MJAIAgentRelationships_SubAgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRelationships_SubAgentID_cursor
    
    -- Cascade delete from AIAgentRequest using cursor to call spDeleteAIAgentRequest
    DECLARE @MJAIAgentRequests_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRequests_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRequests_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRequests_AgentID_cursor INTO @MJAIAgentRequests_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRequest] @ID = @MJAIAgentRequests_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRequests_AgentID_cursor INTO @MJAIAgentRequests_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRequests_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRequests_AgentID_cursor
    
    -- Cascade delete from AIAgentRhythmTemplate using cursor to call spDeleteAIAgentRhythmTemplate
    DECLARE @MJAIAgentRhythmTemplates_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRhythmTemplate]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor INTO @MJAIAgentRhythmTemplates_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRhythmTemplate] @ID = @MJAIAgentRhythmTemplates_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor INTO @MJAIAgentRhythmTemplates_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRhythmTemplates_AgentID_cursor
    
    -- Cascade delete from AIAgentRubric using cursor to call spDeleteAIAgentRubric
    DECLARE @MJAIAgentRubrics_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRubrics_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRubric]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRubrics_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRubrics_AgentID_cursor INTO @MJAIAgentRubrics_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRubric] @ID = @MJAIAgentRubrics_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRubrics_AgentID_cursor INTO @MJAIAgentRubrics_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRubrics_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRubrics_AgentID_cursor
    
    -- Cascade delete from AIAgentRun using cursor to call spDeleteAIAgentRun
    DECLARE @MJAIAgentRuns_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRuns_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentRuns_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRuns_AgentID_cursor INTO @MJAIAgentRuns_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRun] @ID = @MJAIAgentRuns_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRuns_AgentID_cursor INTO @MJAIAgentRuns_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRuns_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRuns_AgentID_cursor
    
    -- Cascade delete from AIAgentSearchScope using cursor to call spDeleteAIAgentSearchScope
    DECLARE @MJAIAgentSearchScopes_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSearchScope]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSearchScopes_AgentID_cursor INTO @MJAIAgentSearchScopes_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSearchScope] @ID = @MJAIAgentSearchScopes_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSearchScopes_AgentID_cursor INTO @MJAIAgentSearchScopes_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSearchScopes_AgentID_cursor
    
    -- Cascade delete from AIAgentSession using cursor to call spDeleteAIAgentSession
    DECLARE @MJAIAgentSessions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSessions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSession]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSessions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSessions_AgentID_cursor INTO @MJAIAgentSessions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSession] @ID = @MJAIAgentSessions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSessions_AgentID_cursor INTO @MJAIAgentSessions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSessions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSessions_AgentID_cursor
    
    -- Cascade delete from AIAgentSkill using cursor to call spDeleteAIAgentSkill
    DECLARE @MJAIAgentSkills_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSkills_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSkill]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSkills_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSkills_AgentID_cursor INTO @MJAIAgentSkills_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSkill] @ID = @MJAIAgentSkills_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSkills_AgentID_cursor INTO @MJAIAgentSkills_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSkills_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSkills_AgentID_cursor
    
    -- Cascade delete from AIAgentStep using cursor to call spDeleteAIAgentStep
    DECLARE @MJAIAgentSteps_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSteps_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentStep]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSteps_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSteps_AgentID_cursor INTO @MJAIAgentSteps_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentStep] @ID = @MJAIAgentSteps_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSteps_AgentID_cursor INTO @MJAIAgentSteps_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSteps_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSteps_AgentID_cursor
    
    -- Cascade update on AIAgentStep using cursor to call spUpdateAIAgentStep
    DECLARE @MJAIAgentSteps_SubAgentIDID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_AgentID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_Name nvarchar(255)
    DECLARE @MJAIAgentSteps_SubAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_StepType nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_StartingStep bit
    DECLARE @MJAIAgentSteps_SubAgentID_TimeoutSeconds int
    DECLARE @MJAIAgentSteps_SubAgentID_RetryCount int
    DECLARE @MJAIAgentSteps_SubAgentID_OnErrorBehavior nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_ActionID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_SubAgentID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_PromptID uniqueidentifier
    DECLARE @MJAIAgentSteps_SubAgentID_ActionOutputMapping nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_PositionX int
    DECLARE @MJAIAgentSteps_SubAgentID_PositionY int
    DECLARE @MJAIAgentSteps_SubAgentID_Width int
    DECLARE @MJAIAgentSteps_SubAgentID_Height int
    DECLARE @MJAIAgentSteps_SubAgentID_Status nvarchar(20)
    DECLARE @MJAIAgentSteps_SubAgentID_ActionInputMapping nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_LoopBodyType nvarchar(50)
    DECLARE @MJAIAgentSteps_SubAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgentSteps_SubAgentID_StepTypeID uniqueidentifier
    DECLARE cascade_update_MJAIAgentSteps_SubAgentID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [Name], [Description], [StepType], [StartingStep], [TimeoutSeconds], [RetryCount], [OnErrorBehavior], [ActionID], [SubAgentID], [PromptID], [ActionOutputMapping], [PositionX], [PositionY], [Width], [Height], [Status], [ActionInputMapping], [LoopBodyType], [Configuration], [StepTypeID]
        FROM [${flyway:defaultSchema}].[AIAgentStep]
        WHERE [SubAgentID] = @ID

    OPEN cascade_update_MJAIAgentSteps_SubAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentSteps_SubAgentID_cursor INTO @MJAIAgentSteps_SubAgentIDID, @MJAIAgentSteps_SubAgentID_AgentID, @MJAIAgentSteps_SubAgentID_Name, @MJAIAgentSteps_SubAgentID_Description, @MJAIAgentSteps_SubAgentID_StepType, @MJAIAgentSteps_SubAgentID_StartingStep, @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @MJAIAgentSteps_SubAgentID_RetryCount, @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @MJAIAgentSteps_SubAgentID_ActionID, @MJAIAgentSteps_SubAgentID_SubAgentID, @MJAIAgentSteps_SubAgentID_PromptID, @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @MJAIAgentSteps_SubAgentID_PositionX, @MJAIAgentSteps_SubAgentID_PositionY, @MJAIAgentSteps_SubAgentID_Width, @MJAIAgentSteps_SubAgentID_Height, @MJAIAgentSteps_SubAgentID_Status, @MJAIAgentSteps_SubAgentID_ActionInputMapping, @MJAIAgentSteps_SubAgentID_LoopBodyType, @MJAIAgentSteps_SubAgentID_Configuration, @MJAIAgentSteps_SubAgentID_StepTypeID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentSteps_SubAgentID_SubAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentStep] @ID = @MJAIAgentSteps_SubAgentIDID, @AgentID = @MJAIAgentSteps_SubAgentID_AgentID, @Name = @MJAIAgentSteps_SubAgentID_Name, @Description = @MJAIAgentSteps_SubAgentID_Description, @StepType = @MJAIAgentSteps_SubAgentID_StepType, @StartingStep = @MJAIAgentSteps_SubAgentID_StartingStep, @TimeoutSeconds = @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @RetryCount = @MJAIAgentSteps_SubAgentID_RetryCount, @OnErrorBehavior = @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @ActionID = @MJAIAgentSteps_SubAgentID_ActionID, @SubAgentID_Clear = 1, @SubAgentID = @MJAIAgentSteps_SubAgentID_SubAgentID, @PromptID = @MJAIAgentSteps_SubAgentID_PromptID, @ActionOutputMapping = @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @PositionX = @MJAIAgentSteps_SubAgentID_PositionX, @PositionY = @MJAIAgentSteps_SubAgentID_PositionY, @Width = @MJAIAgentSteps_SubAgentID_Width, @Height = @MJAIAgentSteps_SubAgentID_Height, @Status = @MJAIAgentSteps_SubAgentID_Status, @ActionInputMapping = @MJAIAgentSteps_SubAgentID_ActionInputMapping, @LoopBodyType = @MJAIAgentSteps_SubAgentID_LoopBodyType, @Configuration = @MJAIAgentSteps_SubAgentID_Configuration, @StepTypeID = @MJAIAgentSteps_SubAgentID_StepTypeID

        FETCH NEXT FROM cascade_update_MJAIAgentSteps_SubAgentID_cursor INTO @MJAIAgentSteps_SubAgentIDID, @MJAIAgentSteps_SubAgentID_AgentID, @MJAIAgentSteps_SubAgentID_Name, @MJAIAgentSteps_SubAgentID_Description, @MJAIAgentSteps_SubAgentID_StepType, @MJAIAgentSteps_SubAgentID_StartingStep, @MJAIAgentSteps_SubAgentID_TimeoutSeconds, @MJAIAgentSteps_SubAgentID_RetryCount, @MJAIAgentSteps_SubAgentID_OnErrorBehavior, @MJAIAgentSteps_SubAgentID_ActionID, @MJAIAgentSteps_SubAgentID_SubAgentID, @MJAIAgentSteps_SubAgentID_PromptID, @MJAIAgentSteps_SubAgentID_ActionOutputMapping, @MJAIAgentSteps_SubAgentID_PositionX, @MJAIAgentSteps_SubAgentID_PositionY, @MJAIAgentSteps_SubAgentID_Width, @MJAIAgentSteps_SubAgentID_Height, @MJAIAgentSteps_SubAgentID_Status, @MJAIAgentSteps_SubAgentID_ActionInputMapping, @MJAIAgentSteps_SubAgentID_LoopBodyType, @MJAIAgentSteps_SubAgentID_Configuration, @MJAIAgentSteps_SubAgentID_StepTypeID
    END

    CLOSE cascade_update_MJAIAgentSteps_SubAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgentSteps_SubAgentID_cursor
    
    -- Cascade delete from AIAgentSuggestion using cursor to call spDeleteAIAgentSuggestion
    DECLARE @MJAIAgentSuggestions_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentSuggestions_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentSuggestion]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentSuggestions_AgentID_cursor INTO @MJAIAgentSuggestions_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentSuggestion] @ID = @MJAIAgentSuggestions_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentSuggestions_AgentID_cursor INTO @MJAIAgentSuggestions_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentSuggestions_AgentID_cursor
    
    -- Cascade delete from AIAgentUserPolicy using cursor to call spDeleteAIAgentUserPolicy
    DECLARE @MJAIAgentUserPolicies_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentUserPolicy]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentUserPolicies_AgentID_cursor INTO @MJAIAgentUserPolicies_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy] @ID = @MJAIAgentUserPolicies_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentUserPolicies_AgentID_cursor INTO @MJAIAgentUserPolicies_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIAgentUserPolicies_AgentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_ParentIDID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_Name nvarchar(255)
    DECLARE @MJAIAgents_ParentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_ExposeAsAction bit
    DECLARE @MJAIAgents_ParentID_ExecutionOrder int
    DECLARE @MJAIAgents_ParentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_EnableContextCompression bit
    DECLARE @MJAIAgents_ParentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_ParentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_ParentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_Status nvarchar(20)
    DECLARE @MJAIAgents_ParentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_ParentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_ParentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_ParentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_ParentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_ParentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_ParentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_ParentID_MaxTimePerRun int
    DECLARE @MJAIAgents_ParentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_ParentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_ParentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_ParentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_ParentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_ParentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_InjectNotes bit
    DECLARE @MJAIAgents_ParentID_MaxNotesToInject int
    DECLARE @MJAIAgents_ParentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_ParentID_InjectExamples bit
    DECLARE @MJAIAgents_ParentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_ParentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_ParentID_IsRestricted bit
    DECLARE @MJAIAgents_ParentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_ParentID_MaxMessages int
    DECLARE @MJAIAgents_ParentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_ParentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_ParentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_NoteRetentionDays int
    DECLARE @MJAIAgents_ParentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_ParentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_ParentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_ParentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_ParentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_ParentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_ParentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_ParentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_ParentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_ParentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_RequirePlanMode bit
    DECLARE @MJAIAgents_ParentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_ParentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_ParentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_ParentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_ParentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_ParentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_ParentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_ParentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_ParentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_ParentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_ParentID_AllowInFlightMemorySearch bit
    DECLARE cascade_update_MJAIAgents_ParentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJAIAgents_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_ParentID_cursor INTO @MJAIAgents_ParentIDID, @MJAIAgents_ParentID_Name, @MJAIAgents_ParentID_Description, @MJAIAgents_ParentID_LogoURL, @MJAIAgents_ParentID_ParentID, @MJAIAgents_ParentID_ExposeAsAction, @MJAIAgents_ParentID_ExecutionOrder, @MJAIAgents_ParentID_ExecutionMode, @MJAIAgents_ParentID_EnableContextCompression, @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @MJAIAgents_ParentID_ContextCompressionPromptID, @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @MJAIAgents_ParentID_TypeID, @MJAIAgents_ParentID_Status, @MJAIAgents_ParentID_DriverClass, @MJAIAgents_ParentID_IconClass, @MJAIAgents_ParentID_ModelSelectionMode, @MJAIAgents_ParentID_PayloadDownstreamPaths, @MJAIAgents_ParentID_PayloadUpstreamPaths, @MJAIAgents_ParentID_PayloadSelfReadPaths, @MJAIAgents_ParentID_PayloadSelfWritePaths, @MJAIAgents_ParentID_PayloadScope, @MJAIAgents_ParentID_FinalPayloadValidation, @MJAIAgents_ParentID_FinalPayloadValidationMode, @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MJAIAgents_ParentID_MaxCostPerRun, @MJAIAgents_ParentID_MaxTokensPerRun, @MJAIAgents_ParentID_MaxIterationsPerRun, @MJAIAgents_ParentID_MaxTimePerRun, @MJAIAgents_ParentID_MinExecutionsPerRun, @MJAIAgents_ParentID_MaxExecutionsPerRun, @MJAIAgents_ParentID_StartingPayloadValidation, @MJAIAgents_ParentID_StartingPayloadValidationMode, @MJAIAgents_ParentID_DefaultPromptEffortLevel, @MJAIAgents_ParentID_ChatHandlingOption, @MJAIAgents_ParentID_DefaultArtifactTypeID, @MJAIAgents_ParentID_OwnerUserID, @MJAIAgents_ParentID_InvocationMode, @MJAIAgents_ParentID_ArtifactCreationMode, @MJAIAgents_ParentID_FunctionalRequirements, @MJAIAgents_ParentID_TechnicalDesign, @MJAIAgents_ParentID_InjectNotes, @MJAIAgents_ParentID_MaxNotesToInject, @MJAIAgents_ParentID_NoteInjectionStrategy, @MJAIAgents_ParentID_InjectExamples, @MJAIAgents_ParentID_MaxExamplesToInject, @MJAIAgents_ParentID_ExampleInjectionStrategy, @MJAIAgents_ParentID_IsRestricted, @MJAIAgents_ParentID_MessageMode, @MJAIAgents_ParentID_MaxMessages, @MJAIAgents_ParentID_AttachmentStorageProviderID, @MJAIAgents_ParentID_AttachmentRootPath, @MJAIAgents_ParentID_InlineStorageThresholdBytes, @MJAIAgents_ParentID_AgentTypePromptParams, @MJAIAgents_ParentID_ScopeConfig, @MJAIAgents_ParentID_NoteRetentionDays, @MJAIAgents_ParentID_ExampleRetentionDays, @MJAIAgents_ParentID_AutoArchiveEnabled, @MJAIAgents_ParentID_RerankerConfiguration, @MJAIAgents_ParentID_CategoryID, @MJAIAgents_ParentID_AllowEphemeralClientTools, @MJAIAgents_ParentID_DefaultStorageAccountID, @MJAIAgents_ParentID_SearchScopeAccess, @MJAIAgents_ParentID_AcceptUnregisteredFiles, @MJAIAgents_ParentID_DefaultCoAgentID, @MJAIAgents_ParentID_TypeConfiguration, @MJAIAgents_ParentID_AllowMemoryWrite, @MJAIAgents_ParentID_RecordingDefault, @MJAIAgents_ParentID_RecordingStorageProviderID, @MJAIAgents_ParentID_DefaultMediaCollectionID, @MJAIAgents_ParentID_SupportsPlanMode, @MJAIAgents_ParentID_AcceptsSkills, @MJAIAgents_ParentID_SkillActivationMode, @MJAIAgents_ParentID_RequirePlanMode, @MJAIAgents_ParentID_ContextWindowMaxTokens, @MJAIAgents_ParentID_CompactionTriggerPercent, @MJAIAgents_ParentID_CompactionTargetPercent, @MJAIAgents_ParentID_ConversationSummaryPromptID, @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @MJAIAgents_ParentID_Isolation, @MJAIAgents_ParentID_BaseAgentID, @MJAIAgents_ParentID_InstantiationMode, @MJAIAgents_ParentID_AdditionalInstructions, @MJAIAgents_ParentID_IsPrimaryInstance, @MJAIAgents_ParentID_Configuration, @MJAIAgents_ParentID_AllowInFlightMemorySearch

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_ParentIDID, @Name = @MJAIAgents_ParentID_Name, @Description = @MJAIAgents_ParentID_Description, @LogoURL = @MJAIAgents_ParentID_LogoURL, @ParentID_Clear = 1, @ParentID = @MJAIAgents_ParentID_ParentID, @ExposeAsAction = @MJAIAgents_ParentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_ParentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_ParentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_ParentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_ParentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_ParentID_TypeID, @Status = @MJAIAgents_ParentID_Status, @DriverClass = @MJAIAgents_ParentID_DriverClass, @IconClass = @MJAIAgents_ParentID_IconClass, @ModelSelectionMode = @MJAIAgents_ParentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_ParentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_ParentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_ParentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_ParentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_ParentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_ParentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_ParentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_ParentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_ParentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_ParentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_ParentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_ParentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_ParentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_ParentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_ParentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_ParentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_ParentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_ParentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_ParentID_OwnerUserID, @InvocationMode = @MJAIAgents_ParentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_ParentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_ParentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_ParentID_TechnicalDesign, @InjectNotes = @MJAIAgents_ParentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_ParentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_ParentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_ParentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_ParentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_ParentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_ParentID_IsRestricted, @MessageMode = @MJAIAgents_ParentID_MessageMode, @MaxMessages = @MJAIAgents_ParentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_ParentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_ParentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_ParentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_ParentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_ParentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_ParentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_ParentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_ParentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_ParentID_RerankerConfiguration, @CategoryID = @MJAIAgents_ParentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_ParentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_ParentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_ParentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_ParentID_AcceptUnregisteredFiles, @DefaultCoAgentID = @MJAIAgents_ParentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_ParentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_ParentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_ParentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_ParentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_ParentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_ParentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_ParentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_ParentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_ParentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_ParentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_ParentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_ParentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_ParentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_ParentID_Isolation, @BaseAgentID = @MJAIAgents_ParentID_BaseAgentID, @InstantiationMode = @MJAIAgents_ParentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_ParentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_ParentID_IsPrimaryInstance, @Configuration = @MJAIAgents_ParentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_ParentID_AllowInFlightMemorySearch

        FETCH NEXT FROM cascade_update_MJAIAgents_ParentID_cursor INTO @MJAIAgents_ParentIDID, @MJAIAgents_ParentID_Name, @MJAIAgents_ParentID_Description, @MJAIAgents_ParentID_LogoURL, @MJAIAgents_ParentID_ParentID, @MJAIAgents_ParentID_ExposeAsAction, @MJAIAgents_ParentID_ExecutionOrder, @MJAIAgents_ParentID_ExecutionMode, @MJAIAgents_ParentID_EnableContextCompression, @MJAIAgents_ParentID_ContextCompressionMessageThreshold, @MJAIAgents_ParentID_ContextCompressionPromptID, @MJAIAgents_ParentID_ContextCompressionMessageRetentionCount, @MJAIAgents_ParentID_TypeID, @MJAIAgents_ParentID_Status, @MJAIAgents_ParentID_DriverClass, @MJAIAgents_ParentID_IconClass, @MJAIAgents_ParentID_ModelSelectionMode, @MJAIAgents_ParentID_PayloadDownstreamPaths, @MJAIAgents_ParentID_PayloadUpstreamPaths, @MJAIAgents_ParentID_PayloadSelfReadPaths, @MJAIAgents_ParentID_PayloadSelfWritePaths, @MJAIAgents_ParentID_PayloadScope, @MJAIAgents_ParentID_FinalPayloadValidation, @MJAIAgents_ParentID_FinalPayloadValidationMode, @MJAIAgents_ParentID_FinalPayloadValidationMaxRetries, @MJAIAgents_ParentID_MaxCostPerRun, @MJAIAgents_ParentID_MaxTokensPerRun, @MJAIAgents_ParentID_MaxIterationsPerRun, @MJAIAgents_ParentID_MaxTimePerRun, @MJAIAgents_ParentID_MinExecutionsPerRun, @MJAIAgents_ParentID_MaxExecutionsPerRun, @MJAIAgents_ParentID_StartingPayloadValidation, @MJAIAgents_ParentID_StartingPayloadValidationMode, @MJAIAgents_ParentID_DefaultPromptEffortLevel, @MJAIAgents_ParentID_ChatHandlingOption, @MJAIAgents_ParentID_DefaultArtifactTypeID, @MJAIAgents_ParentID_OwnerUserID, @MJAIAgents_ParentID_InvocationMode, @MJAIAgents_ParentID_ArtifactCreationMode, @MJAIAgents_ParentID_FunctionalRequirements, @MJAIAgents_ParentID_TechnicalDesign, @MJAIAgents_ParentID_InjectNotes, @MJAIAgents_ParentID_MaxNotesToInject, @MJAIAgents_ParentID_NoteInjectionStrategy, @MJAIAgents_ParentID_InjectExamples, @MJAIAgents_ParentID_MaxExamplesToInject, @MJAIAgents_ParentID_ExampleInjectionStrategy, @MJAIAgents_ParentID_IsRestricted, @MJAIAgents_ParentID_MessageMode, @MJAIAgents_ParentID_MaxMessages, @MJAIAgents_ParentID_AttachmentStorageProviderID, @MJAIAgents_ParentID_AttachmentRootPath, @MJAIAgents_ParentID_InlineStorageThresholdBytes, @MJAIAgents_ParentID_AgentTypePromptParams, @MJAIAgents_ParentID_ScopeConfig, @MJAIAgents_ParentID_NoteRetentionDays, @MJAIAgents_ParentID_ExampleRetentionDays, @MJAIAgents_ParentID_AutoArchiveEnabled, @MJAIAgents_ParentID_RerankerConfiguration, @MJAIAgents_ParentID_CategoryID, @MJAIAgents_ParentID_AllowEphemeralClientTools, @MJAIAgents_ParentID_DefaultStorageAccountID, @MJAIAgents_ParentID_SearchScopeAccess, @MJAIAgents_ParentID_AcceptUnregisteredFiles, @MJAIAgents_ParentID_DefaultCoAgentID, @MJAIAgents_ParentID_TypeConfiguration, @MJAIAgents_ParentID_AllowMemoryWrite, @MJAIAgents_ParentID_RecordingDefault, @MJAIAgents_ParentID_RecordingStorageProviderID, @MJAIAgents_ParentID_DefaultMediaCollectionID, @MJAIAgents_ParentID_SupportsPlanMode, @MJAIAgents_ParentID_AcceptsSkills, @MJAIAgents_ParentID_SkillActivationMode, @MJAIAgents_ParentID_RequirePlanMode, @MJAIAgents_ParentID_ContextWindowMaxTokens, @MJAIAgents_ParentID_CompactionTriggerPercent, @MJAIAgents_ParentID_CompactionTargetPercent, @MJAIAgents_ParentID_ConversationSummaryPromptID, @MJAIAgents_ParentID_DeclareActionsAsNativeTools, @MJAIAgents_ParentID_MaxSubAgentConsultRounds, @MJAIAgents_ParentID_Isolation, @MJAIAgents_ParentID_BaseAgentID, @MJAIAgents_ParentID_InstantiationMode, @MJAIAgents_ParentID_AdditionalInstructions, @MJAIAgents_ParentID_IsPrimaryInstance, @MJAIAgents_ParentID_Configuration, @MJAIAgents_ParentID_AllowInFlightMemorySearch
    END

    CLOSE cascade_update_MJAIAgents_ParentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_ParentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_DefaultCoAgentIDID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_Name nvarchar(255)
    DECLARE @MJAIAgents_DefaultCoAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_ExposeAsAction bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ExecutionOrder int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_EnableContextCompression bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_DefaultCoAgentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_Status nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_DefaultCoAgentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_DefaultCoAgentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxTimePerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_DefaultCoAgentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_InjectNotes bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxNotesToInject int
    DECLARE @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_InjectExamples bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_IsRestricted bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxMessages int
    DECLARE @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_NoteRetentionDays int
    DECLARE @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_DefaultCoAgentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_DefaultCoAgentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_DefaultCoAgentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_RequirePlanMode bit
    DECLARE @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_DefaultCoAgentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_DefaultCoAgentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_DefaultCoAgentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_DefaultCoAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch bit
    DECLARE cascade_update_MJAIAgents_DefaultCoAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [DefaultCoAgentID] = @ID

    OPEN cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_DefaultCoAgentID_cursor INTO @MJAIAgents_DefaultCoAgentIDID, @MJAIAgents_DefaultCoAgentID_Name, @MJAIAgents_DefaultCoAgentID_Description, @MJAIAgents_DefaultCoAgentID_LogoURL, @MJAIAgents_DefaultCoAgentID_ParentID, @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @MJAIAgents_DefaultCoAgentID_ExecutionMode, @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_DefaultCoAgentID_TypeID, @MJAIAgents_DefaultCoAgentID_Status, @MJAIAgents_DefaultCoAgentID_DriverClass, @MJAIAgents_DefaultCoAgentID_IconClass, @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @MJAIAgents_DefaultCoAgentID_PayloadScope, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @MJAIAgents_DefaultCoAgentID_OwnerUserID, @MJAIAgents_DefaultCoAgentID_InvocationMode, @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @MJAIAgents_DefaultCoAgentID_InjectNotes, @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @MJAIAgents_DefaultCoAgentID_InjectExamples, @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @MJAIAgents_DefaultCoAgentID_IsRestricted, @MJAIAgents_DefaultCoAgentID_MessageMode, @MJAIAgents_DefaultCoAgentID_MaxMessages, @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @MJAIAgents_DefaultCoAgentID_ScopeConfig, @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @MJAIAgents_DefaultCoAgentID_CategoryID, @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @MJAIAgents_DefaultCoAgentID_RecordingDefault, @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @MJAIAgents_DefaultCoAgentID_Isolation, @MJAIAgents_DefaultCoAgentID_BaseAgentID, @MJAIAgents_DefaultCoAgentID_InstantiationMode, @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @MJAIAgents_DefaultCoAgentID_Configuration, @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_DefaultCoAgentIDID, @Name = @MJAIAgents_DefaultCoAgentID_Name, @Description = @MJAIAgents_DefaultCoAgentID_Description, @LogoURL = @MJAIAgents_DefaultCoAgentID_LogoURL, @ParentID = @MJAIAgents_DefaultCoAgentID_ParentID, @ExposeAsAction = @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_DefaultCoAgentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_DefaultCoAgentID_TypeID, @Status = @MJAIAgents_DefaultCoAgentID_Status, @DriverClass = @MJAIAgents_DefaultCoAgentID_DriverClass, @IconClass = @MJAIAgents_DefaultCoAgentID_IconClass, @ModelSelectionMode = @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_DefaultCoAgentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_DefaultCoAgentID_OwnerUserID, @InvocationMode = @MJAIAgents_DefaultCoAgentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @InjectNotes = @MJAIAgents_DefaultCoAgentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_DefaultCoAgentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_DefaultCoAgentID_IsRestricted, @MessageMode = @MJAIAgents_DefaultCoAgentID_MessageMode, @MaxMessages = @MJAIAgents_DefaultCoAgentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_DefaultCoAgentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @CategoryID = @MJAIAgents_DefaultCoAgentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @DefaultCoAgentID_Clear = 1, @DefaultCoAgentID = @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_DefaultCoAgentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_DefaultCoAgentID_Isolation, @BaseAgentID = @MJAIAgents_DefaultCoAgentID_BaseAgentID, @InstantiationMode = @MJAIAgents_DefaultCoAgentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @Configuration = @MJAIAgents_DefaultCoAgentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch

        FETCH NEXT FROM cascade_update_MJAIAgents_DefaultCoAgentID_cursor INTO @MJAIAgents_DefaultCoAgentIDID, @MJAIAgents_DefaultCoAgentID_Name, @MJAIAgents_DefaultCoAgentID_Description, @MJAIAgents_DefaultCoAgentID_LogoURL, @MJAIAgents_DefaultCoAgentID_ParentID, @MJAIAgents_DefaultCoAgentID_ExposeAsAction, @MJAIAgents_DefaultCoAgentID_ExecutionOrder, @MJAIAgents_DefaultCoAgentID_ExecutionMode, @MJAIAgents_DefaultCoAgentID_EnableContextCompression, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageThreshold, @MJAIAgents_DefaultCoAgentID_ContextCompressionPromptID, @MJAIAgents_DefaultCoAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_DefaultCoAgentID_TypeID, @MJAIAgents_DefaultCoAgentID_Status, @MJAIAgents_DefaultCoAgentID_DriverClass, @MJAIAgents_DefaultCoAgentID_IconClass, @MJAIAgents_DefaultCoAgentID_ModelSelectionMode, @MJAIAgents_DefaultCoAgentID_PayloadDownstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadUpstreamPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfReadPaths, @MJAIAgents_DefaultCoAgentID_PayloadSelfWritePaths, @MJAIAgents_DefaultCoAgentID_PayloadScope, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidation, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_DefaultCoAgentID_MaxCostPerRun, @MJAIAgents_DefaultCoAgentID_MaxTokensPerRun, @MJAIAgents_DefaultCoAgentID_MaxIterationsPerRun, @MJAIAgents_DefaultCoAgentID_MaxTimePerRun, @MJAIAgents_DefaultCoAgentID_MinExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_MaxExecutionsPerRun, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidation, @MJAIAgents_DefaultCoAgentID_StartingPayloadValidationMode, @MJAIAgents_DefaultCoAgentID_DefaultPromptEffortLevel, @MJAIAgents_DefaultCoAgentID_ChatHandlingOption, @MJAIAgents_DefaultCoAgentID_DefaultArtifactTypeID, @MJAIAgents_DefaultCoAgentID_OwnerUserID, @MJAIAgents_DefaultCoAgentID_InvocationMode, @MJAIAgents_DefaultCoAgentID_ArtifactCreationMode, @MJAIAgents_DefaultCoAgentID_FunctionalRequirements, @MJAIAgents_DefaultCoAgentID_TechnicalDesign, @MJAIAgents_DefaultCoAgentID_InjectNotes, @MJAIAgents_DefaultCoAgentID_MaxNotesToInject, @MJAIAgents_DefaultCoAgentID_NoteInjectionStrategy, @MJAIAgents_DefaultCoAgentID_InjectExamples, @MJAIAgents_DefaultCoAgentID_MaxExamplesToInject, @MJAIAgents_DefaultCoAgentID_ExampleInjectionStrategy, @MJAIAgents_DefaultCoAgentID_IsRestricted, @MJAIAgents_DefaultCoAgentID_MessageMode, @MJAIAgents_DefaultCoAgentID_MaxMessages, @MJAIAgents_DefaultCoAgentID_AttachmentStorageProviderID, @MJAIAgents_DefaultCoAgentID_AttachmentRootPath, @MJAIAgents_DefaultCoAgentID_InlineStorageThresholdBytes, @MJAIAgents_DefaultCoAgentID_AgentTypePromptParams, @MJAIAgents_DefaultCoAgentID_ScopeConfig, @MJAIAgents_DefaultCoAgentID_NoteRetentionDays, @MJAIAgents_DefaultCoAgentID_ExampleRetentionDays, @MJAIAgents_DefaultCoAgentID_AutoArchiveEnabled, @MJAIAgents_DefaultCoAgentID_RerankerConfiguration, @MJAIAgents_DefaultCoAgentID_CategoryID, @MJAIAgents_DefaultCoAgentID_AllowEphemeralClientTools, @MJAIAgents_DefaultCoAgentID_DefaultStorageAccountID, @MJAIAgents_DefaultCoAgentID_SearchScopeAccess, @MJAIAgents_DefaultCoAgentID_AcceptUnregisteredFiles, @MJAIAgents_DefaultCoAgentID_DefaultCoAgentID, @MJAIAgents_DefaultCoAgentID_TypeConfiguration, @MJAIAgents_DefaultCoAgentID_AllowMemoryWrite, @MJAIAgents_DefaultCoAgentID_RecordingDefault, @MJAIAgents_DefaultCoAgentID_RecordingStorageProviderID, @MJAIAgents_DefaultCoAgentID_DefaultMediaCollectionID, @MJAIAgents_DefaultCoAgentID_SupportsPlanMode, @MJAIAgents_DefaultCoAgentID_AcceptsSkills, @MJAIAgents_DefaultCoAgentID_SkillActivationMode, @MJAIAgents_DefaultCoAgentID_RequirePlanMode, @MJAIAgents_DefaultCoAgentID_ContextWindowMaxTokens, @MJAIAgents_DefaultCoAgentID_CompactionTriggerPercent, @MJAIAgents_DefaultCoAgentID_CompactionTargetPercent, @MJAIAgents_DefaultCoAgentID_ConversationSummaryPromptID, @MJAIAgents_DefaultCoAgentID_DeclareActionsAsNativeTools, @MJAIAgents_DefaultCoAgentID_MaxSubAgentConsultRounds, @MJAIAgents_DefaultCoAgentID_Isolation, @MJAIAgents_DefaultCoAgentID_BaseAgentID, @MJAIAgents_DefaultCoAgentID_InstantiationMode, @MJAIAgents_DefaultCoAgentID_AdditionalInstructions, @MJAIAgents_DefaultCoAgentID_IsPrimaryInstance, @MJAIAgents_DefaultCoAgentID_Configuration, @MJAIAgents_DefaultCoAgentID_AllowInFlightMemorySearch
    END

    CLOSE cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_DefaultCoAgentID_cursor
    
    -- Cascade update on AIAgent using cursor to call spUpdateAIAgent
    DECLARE @MJAIAgents_BaseAgentIDID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_Name nvarchar(255)
    DECLARE @MJAIAgents_BaseAgentID_Description nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_LogoURL nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_ParentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_ExposeAsAction bit
    DECLARE @MJAIAgents_BaseAgentID_ExecutionOrder int
    DECLARE @MJAIAgents_BaseAgentID_ExecutionMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_EnableContextCompression bit
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold int
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionPromptID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount int
    DECLARE @MJAIAgents_BaseAgentID_TypeID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_Status nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_DriverClass nvarchar(255)
    DECLARE @MJAIAgents_BaseAgentID_IconClass nvarchar(100)
    DECLARE @MJAIAgents_BaseAgentID_ModelSelectionMode nvarchar(50)
    DECLARE @MJAIAgents_BaseAgentID_PayloadDownstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadUpstreamPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadSelfReadPaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadSelfWritePaths nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_PayloadScope nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries int
    DECLARE @MJAIAgents_BaseAgentID_MaxCostPerRun decimal(10, 4)
    DECLARE @MJAIAgents_BaseAgentID_MaxTokensPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxIterationsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxTimePerRun int
    DECLARE @MJAIAgents_BaseAgentID_MinExecutionsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_MaxExecutionsPerRun int
    DECLARE @MJAIAgents_BaseAgentID_StartingPayloadValidation nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_StartingPayloadValidationMode nvarchar(25)
    DECLARE @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel int
    DECLARE @MJAIAgents_BaseAgentID_ChatHandlingOption nvarchar(30)
    DECLARE @MJAIAgents_BaseAgentID_DefaultArtifactTypeID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_OwnerUserID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_InvocationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_ArtifactCreationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_InjectNotes bit
    DECLARE @MJAIAgents_BaseAgentID_MaxNotesToInject int
    DECLARE @MJAIAgents_BaseAgentID_NoteInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_InjectExamples bit
    DECLARE @MJAIAgents_BaseAgentID_MaxExamplesToInject int
    DECLARE @MJAIAgents_BaseAgentID_ExampleInjectionStrategy nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_IsRestricted bit
    DECLARE @MJAIAgents_BaseAgentID_MessageMode nvarchar(50)
    DECLARE @MJAIAgents_BaseAgentID_MaxMessages int
    DECLARE @MJAIAgents_BaseAgentID_AttachmentStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_AttachmentRootPath nvarchar(500)
    DECLARE @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes int
    DECLARE @MJAIAgents_BaseAgentID_AgentTypePromptParams nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_ScopeConfig nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_NoteRetentionDays int
    DECLARE @MJAIAgents_BaseAgentID_ExampleRetentionDays int
    DECLARE @MJAIAgents_BaseAgentID_AutoArchiveEnabled bit
    DECLARE @MJAIAgents_BaseAgentID_RerankerConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_CategoryID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_AllowEphemeralClientTools bit
    DECLARE @MJAIAgents_BaseAgentID_DefaultStorageAccountID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_SearchScopeAccess nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles bit
    DECLARE @MJAIAgents_BaseAgentID_DefaultCoAgentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_TypeConfiguration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_AllowMemoryWrite bit
    DECLARE @MJAIAgents_BaseAgentID_RecordingDefault nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_RecordingStorageProviderID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_DefaultMediaCollectionID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_SupportsPlanMode bit
    DECLARE @MJAIAgents_BaseAgentID_AcceptsSkills nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_SkillActivationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_RequirePlanMode bit
    DECLARE @MJAIAgents_BaseAgentID_ContextWindowMaxTokens int
    DECLARE @MJAIAgents_BaseAgentID_CompactionTriggerPercent int
    DECLARE @MJAIAgents_BaseAgentID_CompactionTargetPercent int
    DECLARE @MJAIAgents_BaseAgentID_ConversationSummaryPromptID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools bit
    DECLARE @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds int
    DECLARE @MJAIAgents_BaseAgentID_Isolation nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_BaseAgentID uniqueidentifier
    DECLARE @MJAIAgents_BaseAgentID_InstantiationMode nvarchar(20)
    DECLARE @MJAIAgents_BaseAgentID_AdditionalInstructions nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_IsPrimaryInstance bit
    DECLARE @MJAIAgents_BaseAgentID_Configuration nvarchar(MAX)
    DECLARE @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch bit
    DECLARE cascade_update_MJAIAgents_BaseAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [LogoURL], [ParentID], [ExposeAsAction], [ExecutionOrder], [ExecutionMode], [EnableContextCompression], [ContextCompressionMessageThreshold], [ContextCompressionPromptID], [ContextCompressionMessageRetentionCount], [TypeID], [Status], [DriverClass], [IconClass], [ModelSelectionMode], [PayloadDownstreamPaths], [PayloadUpstreamPaths], [PayloadSelfReadPaths], [PayloadSelfWritePaths], [PayloadScope], [FinalPayloadValidation], [FinalPayloadValidationMode], [FinalPayloadValidationMaxRetries], [MaxCostPerRun], [MaxTokensPerRun], [MaxIterationsPerRun], [MaxTimePerRun], [MinExecutionsPerRun], [MaxExecutionsPerRun], [StartingPayloadValidation], [StartingPayloadValidationMode], [DefaultPromptEffortLevel], [ChatHandlingOption], [DefaultArtifactTypeID], [OwnerUserID], [InvocationMode], [ArtifactCreationMode], [FunctionalRequirements], [TechnicalDesign], [InjectNotes], [MaxNotesToInject], [NoteInjectionStrategy], [InjectExamples], [MaxExamplesToInject], [ExampleInjectionStrategy], [IsRestricted], [MessageMode], [MaxMessages], [AttachmentStorageProviderID], [AttachmentRootPath], [InlineStorageThresholdBytes], [AgentTypePromptParams], [ScopeConfig], [NoteRetentionDays], [ExampleRetentionDays], [AutoArchiveEnabled], [RerankerConfiguration], [CategoryID], [AllowEphemeralClientTools], [DefaultStorageAccountID], [SearchScopeAccess], [AcceptUnregisteredFiles], [DefaultCoAgentID], [TypeConfiguration], [AllowMemoryWrite], [RecordingDefault], [RecordingStorageProviderID], [DefaultMediaCollectionID], [SupportsPlanMode], [AcceptsSkills], [SkillActivationMode], [RequirePlanMode], [ContextWindowMaxTokens], [CompactionTriggerPercent], [CompactionTargetPercent], [ConversationSummaryPromptID], [DeclareActionsAsNativeTools], [MaxSubAgentConsultRounds], [Isolation], [BaseAgentID], [InstantiationMode], [AdditionalInstructions], [IsPrimaryInstance], [Configuration], [AllowInFlightMemorySearch]
        FROM [${flyway:defaultSchema}].[AIAgent]
        WHERE [BaseAgentID] = @ID

    OPEN cascade_update_MJAIAgents_BaseAgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgents_BaseAgentID_cursor INTO @MJAIAgents_BaseAgentIDID, @MJAIAgents_BaseAgentID_Name, @MJAIAgents_BaseAgentID_Description, @MJAIAgents_BaseAgentID_LogoURL, @MJAIAgents_BaseAgentID_ParentID, @MJAIAgents_BaseAgentID_ExposeAsAction, @MJAIAgents_BaseAgentID_ExecutionOrder, @MJAIAgents_BaseAgentID_ExecutionMode, @MJAIAgents_BaseAgentID_EnableContextCompression, @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_BaseAgentID_TypeID, @MJAIAgents_BaseAgentID_Status, @MJAIAgents_BaseAgentID_DriverClass, @MJAIAgents_BaseAgentID_IconClass, @MJAIAgents_BaseAgentID_ModelSelectionMode, @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @MJAIAgents_BaseAgentID_PayloadScope, @MJAIAgents_BaseAgentID_FinalPayloadValidation, @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_BaseAgentID_MaxCostPerRun, @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MJAIAgents_BaseAgentID_MaxTimePerRun, @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @MJAIAgents_BaseAgentID_StartingPayloadValidation, @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @MJAIAgents_BaseAgentID_ChatHandlingOption, @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @MJAIAgents_BaseAgentID_OwnerUserID, @MJAIAgents_BaseAgentID_InvocationMode, @MJAIAgents_BaseAgentID_ArtifactCreationMode, @MJAIAgents_BaseAgentID_FunctionalRequirements, @MJAIAgents_BaseAgentID_TechnicalDesign, @MJAIAgents_BaseAgentID_InjectNotes, @MJAIAgents_BaseAgentID_MaxNotesToInject, @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @MJAIAgents_BaseAgentID_InjectExamples, @MJAIAgents_BaseAgentID_MaxExamplesToInject, @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @MJAIAgents_BaseAgentID_IsRestricted, @MJAIAgents_BaseAgentID_MessageMode, @MJAIAgents_BaseAgentID_MaxMessages, @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @MJAIAgents_BaseAgentID_AttachmentRootPath, @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @MJAIAgents_BaseAgentID_AgentTypePromptParams, @MJAIAgents_BaseAgentID_ScopeConfig, @MJAIAgents_BaseAgentID_NoteRetentionDays, @MJAIAgents_BaseAgentID_ExampleRetentionDays, @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @MJAIAgents_BaseAgentID_RerankerConfiguration, @MJAIAgents_BaseAgentID_CategoryID, @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @MJAIAgents_BaseAgentID_SearchScopeAccess, @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @MJAIAgents_BaseAgentID_DefaultCoAgentID, @MJAIAgents_BaseAgentID_TypeConfiguration, @MJAIAgents_BaseAgentID_AllowMemoryWrite, @MJAIAgents_BaseAgentID_RecordingDefault, @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @MJAIAgents_BaseAgentID_SupportsPlanMode, @MJAIAgents_BaseAgentID_AcceptsSkills, @MJAIAgents_BaseAgentID_SkillActivationMode, @MJAIAgents_BaseAgentID_RequirePlanMode, @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @MJAIAgents_BaseAgentID_CompactionTargetPercent, @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @MJAIAgents_BaseAgentID_Isolation, @MJAIAgents_BaseAgentID_BaseAgentID, @MJAIAgents_BaseAgentID_InstantiationMode, @MJAIAgents_BaseAgentID_AdditionalInstructions, @MJAIAgents_BaseAgentID_IsPrimaryInstance, @MJAIAgents_BaseAgentID_Configuration, @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgents_BaseAgentID_BaseAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgent] @ID = @MJAIAgents_BaseAgentIDID, @Name = @MJAIAgents_BaseAgentID_Name, @Description = @MJAIAgents_BaseAgentID_Description, @LogoURL = @MJAIAgents_BaseAgentID_LogoURL, @ParentID = @MJAIAgents_BaseAgentID_ParentID, @ExposeAsAction = @MJAIAgents_BaseAgentID_ExposeAsAction, @ExecutionOrder = @MJAIAgents_BaseAgentID_ExecutionOrder, @ExecutionMode = @MJAIAgents_BaseAgentID_ExecutionMode, @EnableContextCompression = @MJAIAgents_BaseAgentID_EnableContextCompression, @ContextCompressionMessageThreshold = @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @ContextCompressionPromptID = @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @ContextCompressionMessageRetentionCount = @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @TypeID = @MJAIAgents_BaseAgentID_TypeID, @Status = @MJAIAgents_BaseAgentID_Status, @DriverClass = @MJAIAgents_BaseAgentID_DriverClass, @IconClass = @MJAIAgents_BaseAgentID_IconClass, @ModelSelectionMode = @MJAIAgents_BaseAgentID_ModelSelectionMode, @PayloadDownstreamPaths = @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @PayloadUpstreamPaths = @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @PayloadSelfReadPaths = @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @PayloadSelfWritePaths = @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @PayloadScope = @MJAIAgents_BaseAgentID_PayloadScope, @FinalPayloadValidation = @MJAIAgents_BaseAgentID_FinalPayloadValidation, @FinalPayloadValidationMode = @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @FinalPayloadValidationMaxRetries = @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MaxCostPerRun = @MJAIAgents_BaseAgentID_MaxCostPerRun, @MaxTokensPerRun = @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MaxIterationsPerRun = @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MaxTimePerRun = @MJAIAgents_BaseAgentID_MaxTimePerRun, @MinExecutionsPerRun = @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MaxExecutionsPerRun = @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @StartingPayloadValidation = @MJAIAgents_BaseAgentID_StartingPayloadValidation, @StartingPayloadValidationMode = @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @DefaultPromptEffortLevel = @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @ChatHandlingOption = @MJAIAgents_BaseAgentID_ChatHandlingOption, @DefaultArtifactTypeID = @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @OwnerUserID = @MJAIAgents_BaseAgentID_OwnerUserID, @InvocationMode = @MJAIAgents_BaseAgentID_InvocationMode, @ArtifactCreationMode = @MJAIAgents_BaseAgentID_ArtifactCreationMode, @FunctionalRequirements = @MJAIAgents_BaseAgentID_FunctionalRequirements, @TechnicalDesign = @MJAIAgents_BaseAgentID_TechnicalDesign, @InjectNotes = @MJAIAgents_BaseAgentID_InjectNotes, @MaxNotesToInject = @MJAIAgents_BaseAgentID_MaxNotesToInject, @NoteInjectionStrategy = @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @InjectExamples = @MJAIAgents_BaseAgentID_InjectExamples, @MaxExamplesToInject = @MJAIAgents_BaseAgentID_MaxExamplesToInject, @ExampleInjectionStrategy = @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @IsRestricted = @MJAIAgents_BaseAgentID_IsRestricted, @MessageMode = @MJAIAgents_BaseAgentID_MessageMode, @MaxMessages = @MJAIAgents_BaseAgentID_MaxMessages, @AttachmentStorageProviderID = @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @AttachmentRootPath = @MJAIAgents_BaseAgentID_AttachmentRootPath, @InlineStorageThresholdBytes = @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @AgentTypePromptParams = @MJAIAgents_BaseAgentID_AgentTypePromptParams, @ScopeConfig = @MJAIAgents_BaseAgentID_ScopeConfig, @NoteRetentionDays = @MJAIAgents_BaseAgentID_NoteRetentionDays, @ExampleRetentionDays = @MJAIAgents_BaseAgentID_ExampleRetentionDays, @AutoArchiveEnabled = @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @RerankerConfiguration = @MJAIAgents_BaseAgentID_RerankerConfiguration, @CategoryID = @MJAIAgents_BaseAgentID_CategoryID, @AllowEphemeralClientTools = @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @DefaultStorageAccountID = @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @SearchScopeAccess = @MJAIAgents_BaseAgentID_SearchScopeAccess, @AcceptUnregisteredFiles = @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @DefaultCoAgentID = @MJAIAgents_BaseAgentID_DefaultCoAgentID, @TypeConfiguration = @MJAIAgents_BaseAgentID_TypeConfiguration, @AllowMemoryWrite = @MJAIAgents_BaseAgentID_AllowMemoryWrite, @RecordingDefault = @MJAIAgents_BaseAgentID_RecordingDefault, @RecordingStorageProviderID = @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @DefaultMediaCollectionID = @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @SupportsPlanMode = @MJAIAgents_BaseAgentID_SupportsPlanMode, @AcceptsSkills = @MJAIAgents_BaseAgentID_AcceptsSkills, @SkillActivationMode = @MJAIAgents_BaseAgentID_SkillActivationMode, @RequirePlanMode = @MJAIAgents_BaseAgentID_RequirePlanMode, @ContextWindowMaxTokens = @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @CompactionTriggerPercent = @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @CompactionTargetPercent = @MJAIAgents_BaseAgentID_CompactionTargetPercent, @ConversationSummaryPromptID = @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @DeclareActionsAsNativeTools = @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MaxSubAgentConsultRounds = @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @Isolation = @MJAIAgents_BaseAgentID_Isolation, @BaseAgentID_Clear = 1, @BaseAgentID = @MJAIAgents_BaseAgentID_BaseAgentID, @InstantiationMode = @MJAIAgents_BaseAgentID_InstantiationMode, @AdditionalInstructions = @MJAIAgents_BaseAgentID_AdditionalInstructions, @IsPrimaryInstance = @MJAIAgents_BaseAgentID_IsPrimaryInstance, @Configuration = @MJAIAgents_BaseAgentID_Configuration, @AllowInFlightMemorySearch = @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch

        FETCH NEXT FROM cascade_update_MJAIAgents_BaseAgentID_cursor INTO @MJAIAgents_BaseAgentIDID, @MJAIAgents_BaseAgentID_Name, @MJAIAgents_BaseAgentID_Description, @MJAIAgents_BaseAgentID_LogoURL, @MJAIAgents_BaseAgentID_ParentID, @MJAIAgents_BaseAgentID_ExposeAsAction, @MJAIAgents_BaseAgentID_ExecutionOrder, @MJAIAgents_BaseAgentID_ExecutionMode, @MJAIAgents_BaseAgentID_EnableContextCompression, @MJAIAgents_BaseAgentID_ContextCompressionMessageThreshold, @MJAIAgents_BaseAgentID_ContextCompressionPromptID, @MJAIAgents_BaseAgentID_ContextCompressionMessageRetentionCount, @MJAIAgents_BaseAgentID_TypeID, @MJAIAgents_BaseAgentID_Status, @MJAIAgents_BaseAgentID_DriverClass, @MJAIAgents_BaseAgentID_IconClass, @MJAIAgents_BaseAgentID_ModelSelectionMode, @MJAIAgents_BaseAgentID_PayloadDownstreamPaths, @MJAIAgents_BaseAgentID_PayloadUpstreamPaths, @MJAIAgents_BaseAgentID_PayloadSelfReadPaths, @MJAIAgents_BaseAgentID_PayloadSelfWritePaths, @MJAIAgents_BaseAgentID_PayloadScope, @MJAIAgents_BaseAgentID_FinalPayloadValidation, @MJAIAgents_BaseAgentID_FinalPayloadValidationMode, @MJAIAgents_BaseAgentID_FinalPayloadValidationMaxRetries, @MJAIAgents_BaseAgentID_MaxCostPerRun, @MJAIAgents_BaseAgentID_MaxTokensPerRun, @MJAIAgents_BaseAgentID_MaxIterationsPerRun, @MJAIAgents_BaseAgentID_MaxTimePerRun, @MJAIAgents_BaseAgentID_MinExecutionsPerRun, @MJAIAgents_BaseAgentID_MaxExecutionsPerRun, @MJAIAgents_BaseAgentID_StartingPayloadValidation, @MJAIAgents_BaseAgentID_StartingPayloadValidationMode, @MJAIAgents_BaseAgentID_DefaultPromptEffortLevel, @MJAIAgents_BaseAgentID_ChatHandlingOption, @MJAIAgents_BaseAgentID_DefaultArtifactTypeID, @MJAIAgents_BaseAgentID_OwnerUserID, @MJAIAgents_BaseAgentID_InvocationMode, @MJAIAgents_BaseAgentID_ArtifactCreationMode, @MJAIAgents_BaseAgentID_FunctionalRequirements, @MJAIAgents_BaseAgentID_TechnicalDesign, @MJAIAgents_BaseAgentID_InjectNotes, @MJAIAgents_BaseAgentID_MaxNotesToInject, @MJAIAgents_BaseAgentID_NoteInjectionStrategy, @MJAIAgents_BaseAgentID_InjectExamples, @MJAIAgents_BaseAgentID_MaxExamplesToInject, @MJAIAgents_BaseAgentID_ExampleInjectionStrategy, @MJAIAgents_BaseAgentID_IsRestricted, @MJAIAgents_BaseAgentID_MessageMode, @MJAIAgents_BaseAgentID_MaxMessages, @MJAIAgents_BaseAgentID_AttachmentStorageProviderID, @MJAIAgents_BaseAgentID_AttachmentRootPath, @MJAIAgents_BaseAgentID_InlineStorageThresholdBytes, @MJAIAgents_BaseAgentID_AgentTypePromptParams, @MJAIAgents_BaseAgentID_ScopeConfig, @MJAIAgents_BaseAgentID_NoteRetentionDays, @MJAIAgents_BaseAgentID_ExampleRetentionDays, @MJAIAgents_BaseAgentID_AutoArchiveEnabled, @MJAIAgents_BaseAgentID_RerankerConfiguration, @MJAIAgents_BaseAgentID_CategoryID, @MJAIAgents_BaseAgentID_AllowEphemeralClientTools, @MJAIAgents_BaseAgentID_DefaultStorageAccountID, @MJAIAgents_BaseAgentID_SearchScopeAccess, @MJAIAgents_BaseAgentID_AcceptUnregisteredFiles, @MJAIAgents_BaseAgentID_DefaultCoAgentID, @MJAIAgents_BaseAgentID_TypeConfiguration, @MJAIAgents_BaseAgentID_AllowMemoryWrite, @MJAIAgents_BaseAgentID_RecordingDefault, @MJAIAgents_BaseAgentID_RecordingStorageProviderID, @MJAIAgents_BaseAgentID_DefaultMediaCollectionID, @MJAIAgents_BaseAgentID_SupportsPlanMode, @MJAIAgents_BaseAgentID_AcceptsSkills, @MJAIAgents_BaseAgentID_SkillActivationMode, @MJAIAgents_BaseAgentID_RequirePlanMode, @MJAIAgents_BaseAgentID_ContextWindowMaxTokens, @MJAIAgents_BaseAgentID_CompactionTriggerPercent, @MJAIAgents_BaseAgentID_CompactionTargetPercent, @MJAIAgents_BaseAgentID_ConversationSummaryPromptID, @MJAIAgents_BaseAgentID_DeclareActionsAsNativeTools, @MJAIAgents_BaseAgentID_MaxSubAgentConsultRounds, @MJAIAgents_BaseAgentID_Isolation, @MJAIAgents_BaseAgentID_BaseAgentID, @MJAIAgents_BaseAgentID_InstantiationMode, @MJAIAgents_BaseAgentID_AdditionalInstructions, @MJAIAgents_BaseAgentID_IsPrimaryInstance, @MJAIAgents_BaseAgentID_Configuration, @MJAIAgents_BaseAgentID_AllowInFlightMemorySearch
    END

    CLOSE cascade_update_MJAIAgents_BaseAgentID_cursor
    DEALLOCATE cascade_update_MJAIAgents_BaseAgentID_cursor
    
    -- Cascade delete from AIBridgeAgentIdentity using cursor to call spDeleteAIBridgeAgentIdentity
    DECLARE @MJAIBridgeAgentIdentities_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIBridgeAgentIdentity]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor INTO @MJAIBridgeAgentIdentities_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIBridgeAgentIdentity] @ID = @MJAIBridgeAgentIdentities_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor INTO @MJAIBridgeAgentIdentities_AgentIDID
    END
    
    CLOSE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    DEALLOCATE cascade_delete_MJAIBridgeAgentIdentities_AgentID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_AgentIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_AgentID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TokensUsed int
    DECLARE @MJAIPromptRuns_AgentID_TokensPrompt int
    DECLARE @MJAIPromptRuns_AgentID_TokensCompletion int
    DECLARE @MJAIPromptRuns_AgentID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_Success bit
    DECLARE @MJAIPromptRuns_AgentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_AgentID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_AgentID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_AgentID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_AgentID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_TopK int
    DECLARE @MJAIPromptRuns_AgentID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_AgentID_Seed int
    DECLARE @MJAIPromptRuns_AgentID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_LogProbs bit
    DECLARE @MJAIPromptRuns_AgentID_TopLogProbs int
    DECLARE @MJAIPromptRuns_AgentID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_AgentID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_AgentID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_AgentID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_AgentID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_AgentID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_AgentID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_AgentID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_AgentID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_AgentID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_AgentID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_AgentID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_Cancelled bit
    DECLARE @MJAIPromptRuns_AgentID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_AgentID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_AgentID_CacheHit bit
    DECLARE @MJAIPromptRuns_AgentID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_AgentID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_AgentID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_AgentID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_AgentID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_AgentID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_QueueTime int
    DECLARE @MJAIPromptRuns_AgentID_PromptTime int
    DECLARE @MJAIPromptRuns_AgentID_CompletionTime int
    DECLARE @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_EffortLevel int
    DECLARE @MJAIPromptRuns_AgentID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_AgentID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_AgentID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_AgentID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_AgentID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_AgentID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_AgentID_UserID uniqueidentifier
    DECLARE cascade_update_MJAIPromptRuns_AgentID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIPromptRuns_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_AgentID_cursor INTO @MJAIPromptRuns_AgentIDID, @MJAIPromptRuns_AgentID_PromptID, @MJAIPromptRuns_AgentID_ModelID, @MJAIPromptRuns_AgentID_VendorID, @MJAIPromptRuns_AgentID_AgentID, @MJAIPromptRuns_AgentID_ConfigurationID, @MJAIPromptRuns_AgentID_RunAt, @MJAIPromptRuns_AgentID_CompletedAt, @MJAIPromptRuns_AgentID_ExecutionTimeMS, @MJAIPromptRuns_AgentID_Messages, @MJAIPromptRuns_AgentID_Result, @MJAIPromptRuns_AgentID_TokensUsed, @MJAIPromptRuns_AgentID_TokensPrompt, @MJAIPromptRuns_AgentID_TokensCompletion, @MJAIPromptRuns_AgentID_TotalCost, @MJAIPromptRuns_AgentID_Success, @MJAIPromptRuns_AgentID_ErrorMessage, @MJAIPromptRuns_AgentID_ParentID, @MJAIPromptRuns_AgentID_RunType, @MJAIPromptRuns_AgentID_ExecutionOrder, @MJAIPromptRuns_AgentID_Cost, @MJAIPromptRuns_AgentID_CostCurrency, @MJAIPromptRuns_AgentID_TokensUsedRollup, @MJAIPromptRuns_AgentID_TokensPromptRollup, @MJAIPromptRuns_AgentID_TokensCompletionRollup, @MJAIPromptRuns_AgentID_Temperature, @MJAIPromptRuns_AgentID_TopP, @MJAIPromptRuns_AgentID_TopK, @MJAIPromptRuns_AgentID_MinP, @MJAIPromptRuns_AgentID_FrequencyPenalty, @MJAIPromptRuns_AgentID_PresencePenalty, @MJAIPromptRuns_AgentID_Seed, @MJAIPromptRuns_AgentID_StopSequences, @MJAIPromptRuns_AgentID_ResponseFormat, @MJAIPromptRuns_AgentID_LogProbs, @MJAIPromptRuns_AgentID_TopLogProbs, @MJAIPromptRuns_AgentID_DescendantCost, @MJAIPromptRuns_AgentID_ValidationAttemptCount, @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @MJAIPromptRuns_AgentID_FinalValidationPassed, @MJAIPromptRuns_AgentID_ValidationBehavior, @MJAIPromptRuns_AgentID_RetryStrategy, @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @MJAIPromptRuns_AgentID_FinalValidationError, @MJAIPromptRuns_AgentID_ValidationErrorCount, @MJAIPromptRuns_AgentID_CommonValidationError, @MJAIPromptRuns_AgentID_FirstAttemptAt, @MJAIPromptRuns_AgentID_LastAttemptAt, @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @MJAIPromptRuns_AgentID_ValidationAttempts, @MJAIPromptRuns_AgentID_ValidationSummary, @MJAIPromptRuns_AgentID_FailoverAttempts, @MJAIPromptRuns_AgentID_FailoverErrors, @MJAIPromptRuns_AgentID_FailoverDurations, @MJAIPromptRuns_AgentID_OriginalModelID, @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @MJAIPromptRuns_AgentID_TotalFailoverDuration, @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @MJAIPromptRuns_AgentID_ModelSelection, @MJAIPromptRuns_AgentID_Status, @MJAIPromptRuns_AgentID_Cancelled, @MJAIPromptRuns_AgentID_CancellationReason, @MJAIPromptRuns_AgentID_ModelPowerRank, @MJAIPromptRuns_AgentID_SelectionStrategy, @MJAIPromptRuns_AgentID_CacheHit, @MJAIPromptRuns_AgentID_CacheKey, @MJAIPromptRuns_AgentID_JudgeID, @MJAIPromptRuns_AgentID_JudgeScore, @MJAIPromptRuns_AgentID_WasSelectedResult, @MJAIPromptRuns_AgentID_StreamingEnabled, @MJAIPromptRuns_AgentID_FirstTokenTime, @MJAIPromptRuns_AgentID_ErrorDetails, @MJAIPromptRuns_AgentID_ChildPromptID, @MJAIPromptRuns_AgentID_QueueTime, @MJAIPromptRuns_AgentID_PromptTime, @MJAIPromptRuns_AgentID_CompletionTime, @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @MJAIPromptRuns_AgentID_EffortLevel, @MJAIPromptRuns_AgentID_RunName, @MJAIPromptRuns_AgentID_Comments, @MJAIPromptRuns_AgentID_TestRunID, @MJAIPromptRuns_AgentID_AssistantPrefill, @MJAIPromptRuns_AgentID_TokensCacheRead, @MJAIPromptRuns_AgentID_TokensCacheWrite, @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @MJAIPromptRuns_AgentID_InputUnitsUsed, @MJAIPromptRuns_AgentID_OutputUnitsUsed, @MJAIPromptRuns_AgentID_UsageTypeID, @MJAIPromptRuns_AgentID_ToolCallingMode, @MJAIPromptRuns_AgentID_UserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_AgentIDID, @PromptID = @MJAIPromptRuns_AgentID_PromptID, @ModelID = @MJAIPromptRuns_AgentID_ModelID, @VendorID = @MJAIPromptRuns_AgentID_VendorID, @AgentID_Clear = 1, @AgentID = @MJAIPromptRuns_AgentID_AgentID, @ConfigurationID = @MJAIPromptRuns_AgentID_ConfigurationID, @RunAt = @MJAIPromptRuns_AgentID_RunAt, @CompletedAt = @MJAIPromptRuns_AgentID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_AgentID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_AgentID_Messages, @Result = @MJAIPromptRuns_AgentID_Result, @TokensUsed = @MJAIPromptRuns_AgentID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_AgentID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_AgentID_TokensCompletion, @TotalCost = @MJAIPromptRuns_AgentID_TotalCost, @Success = @MJAIPromptRuns_AgentID_Success, @ErrorMessage = @MJAIPromptRuns_AgentID_ErrorMessage, @ParentID = @MJAIPromptRuns_AgentID_ParentID, @RunType = @MJAIPromptRuns_AgentID_RunType, @ExecutionOrder = @MJAIPromptRuns_AgentID_ExecutionOrder, @Cost = @MJAIPromptRuns_AgentID_Cost, @CostCurrency = @MJAIPromptRuns_AgentID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_AgentID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_AgentID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_AgentID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_AgentID_Temperature, @TopP = @MJAIPromptRuns_AgentID_TopP, @TopK = @MJAIPromptRuns_AgentID_TopK, @MinP = @MJAIPromptRuns_AgentID_MinP, @FrequencyPenalty = @MJAIPromptRuns_AgentID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_AgentID_PresencePenalty, @Seed = @MJAIPromptRuns_AgentID_Seed, @StopSequences = @MJAIPromptRuns_AgentID_StopSequences, @ResponseFormat = @MJAIPromptRuns_AgentID_ResponseFormat, @LogProbs = @MJAIPromptRuns_AgentID_LogProbs, @TopLogProbs = @MJAIPromptRuns_AgentID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_AgentID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_AgentID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_AgentID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_AgentID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_AgentID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_AgentID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_AgentID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_AgentID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_AgentID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_AgentID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_AgentID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_AgentID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_AgentID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_AgentID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_AgentID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_AgentID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_AgentID_TotalFailoverDuration, @RerunFromPromptRunID = @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_AgentID_ModelSelection, @Status = @MJAIPromptRuns_AgentID_Status, @Cancelled = @MJAIPromptRuns_AgentID_Cancelled, @CancellationReason = @MJAIPromptRuns_AgentID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_AgentID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_AgentID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_AgentID_CacheHit, @CacheKey = @MJAIPromptRuns_AgentID_CacheKey, @JudgeID = @MJAIPromptRuns_AgentID_JudgeID, @JudgeScore = @MJAIPromptRuns_AgentID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_AgentID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_AgentID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_AgentID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_AgentID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_AgentID_ChildPromptID, @QueueTime = @MJAIPromptRuns_AgentID_QueueTime, @PromptTime = @MJAIPromptRuns_AgentID_PromptTime, @CompletionTime = @MJAIPromptRuns_AgentID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_AgentID_EffortLevel, @RunName = @MJAIPromptRuns_AgentID_RunName, @Comments = @MJAIPromptRuns_AgentID_Comments, @TestRunID = @MJAIPromptRuns_AgentID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_AgentID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_AgentID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_AgentID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_AgentID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_AgentID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_AgentID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_AgentID_ToolCallingMode, @UserID = @MJAIPromptRuns_AgentID_UserID

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_AgentID_cursor INTO @MJAIPromptRuns_AgentIDID, @MJAIPromptRuns_AgentID_PromptID, @MJAIPromptRuns_AgentID_ModelID, @MJAIPromptRuns_AgentID_VendorID, @MJAIPromptRuns_AgentID_AgentID, @MJAIPromptRuns_AgentID_ConfigurationID, @MJAIPromptRuns_AgentID_RunAt, @MJAIPromptRuns_AgentID_CompletedAt, @MJAIPromptRuns_AgentID_ExecutionTimeMS, @MJAIPromptRuns_AgentID_Messages, @MJAIPromptRuns_AgentID_Result, @MJAIPromptRuns_AgentID_TokensUsed, @MJAIPromptRuns_AgentID_TokensPrompt, @MJAIPromptRuns_AgentID_TokensCompletion, @MJAIPromptRuns_AgentID_TotalCost, @MJAIPromptRuns_AgentID_Success, @MJAIPromptRuns_AgentID_ErrorMessage, @MJAIPromptRuns_AgentID_ParentID, @MJAIPromptRuns_AgentID_RunType, @MJAIPromptRuns_AgentID_ExecutionOrder, @MJAIPromptRuns_AgentID_Cost, @MJAIPromptRuns_AgentID_CostCurrency, @MJAIPromptRuns_AgentID_TokensUsedRollup, @MJAIPromptRuns_AgentID_TokensPromptRollup, @MJAIPromptRuns_AgentID_TokensCompletionRollup, @MJAIPromptRuns_AgentID_Temperature, @MJAIPromptRuns_AgentID_TopP, @MJAIPromptRuns_AgentID_TopK, @MJAIPromptRuns_AgentID_MinP, @MJAIPromptRuns_AgentID_FrequencyPenalty, @MJAIPromptRuns_AgentID_PresencePenalty, @MJAIPromptRuns_AgentID_Seed, @MJAIPromptRuns_AgentID_StopSequences, @MJAIPromptRuns_AgentID_ResponseFormat, @MJAIPromptRuns_AgentID_LogProbs, @MJAIPromptRuns_AgentID_TopLogProbs, @MJAIPromptRuns_AgentID_DescendantCost, @MJAIPromptRuns_AgentID_ValidationAttemptCount, @MJAIPromptRuns_AgentID_SuccessfulValidationCount, @MJAIPromptRuns_AgentID_FinalValidationPassed, @MJAIPromptRuns_AgentID_ValidationBehavior, @MJAIPromptRuns_AgentID_RetryStrategy, @MJAIPromptRuns_AgentID_MaxRetriesConfigured, @MJAIPromptRuns_AgentID_FinalValidationError, @MJAIPromptRuns_AgentID_ValidationErrorCount, @MJAIPromptRuns_AgentID_CommonValidationError, @MJAIPromptRuns_AgentID_FirstAttemptAt, @MJAIPromptRuns_AgentID_LastAttemptAt, @MJAIPromptRuns_AgentID_TotalRetryDurationMS, @MJAIPromptRuns_AgentID_ValidationAttempts, @MJAIPromptRuns_AgentID_ValidationSummary, @MJAIPromptRuns_AgentID_FailoverAttempts, @MJAIPromptRuns_AgentID_FailoverErrors, @MJAIPromptRuns_AgentID_FailoverDurations, @MJAIPromptRuns_AgentID_OriginalModelID, @MJAIPromptRuns_AgentID_OriginalRequestStartTime, @MJAIPromptRuns_AgentID_TotalFailoverDuration, @MJAIPromptRuns_AgentID_RerunFromPromptRunID, @MJAIPromptRuns_AgentID_ModelSelection, @MJAIPromptRuns_AgentID_Status, @MJAIPromptRuns_AgentID_Cancelled, @MJAIPromptRuns_AgentID_CancellationReason, @MJAIPromptRuns_AgentID_ModelPowerRank, @MJAIPromptRuns_AgentID_SelectionStrategy, @MJAIPromptRuns_AgentID_CacheHit, @MJAIPromptRuns_AgentID_CacheKey, @MJAIPromptRuns_AgentID_JudgeID, @MJAIPromptRuns_AgentID_JudgeScore, @MJAIPromptRuns_AgentID_WasSelectedResult, @MJAIPromptRuns_AgentID_StreamingEnabled, @MJAIPromptRuns_AgentID_FirstTokenTime, @MJAIPromptRuns_AgentID_ErrorDetails, @MJAIPromptRuns_AgentID_ChildPromptID, @MJAIPromptRuns_AgentID_QueueTime, @MJAIPromptRuns_AgentID_PromptTime, @MJAIPromptRuns_AgentID_CompletionTime, @MJAIPromptRuns_AgentID_ModelSpecificResponseDetails, @MJAIPromptRuns_AgentID_EffortLevel, @MJAIPromptRuns_AgentID_RunName, @MJAIPromptRuns_AgentID_Comments, @MJAIPromptRuns_AgentID_TestRunID, @MJAIPromptRuns_AgentID_AssistantPrefill, @MJAIPromptRuns_AgentID_TokensCacheRead, @MJAIPromptRuns_AgentID_TokensCacheWrite, @MJAIPromptRuns_AgentID_TokensCacheReadRollup, @MJAIPromptRuns_AgentID_TokensCacheWriteRollup, @MJAIPromptRuns_AgentID_InputUnitsUsed, @MJAIPromptRuns_AgentID_OutputUnitsUsed, @MJAIPromptRuns_AgentID_UsageTypeID, @MJAIPromptRuns_AgentID_ToolCallingMode, @MJAIPromptRuns_AgentID_UserID
    END

    CLOSE cascade_update_MJAIPromptRuns_AgentID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_AgentID_cursor
    
    -- Cascade update on AIResultCache using cursor to call spUpdateAIResultCache
    DECLARE @MJAIResultCache_AgentIDID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AIPromptID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AIModelID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_RunAt datetimeoffset
    DECLARE @MJAIResultCache_AgentID_PromptText nvarchar(MAX)
    DECLARE @MJAIResultCache_AgentID_ResultText nvarchar(MAX)
    DECLARE @MJAIResultCache_AgentID_Status nvarchar(50)
    DECLARE @MJAIResultCache_AgentID_ExpiredOn datetimeoffset
    DECLARE @MJAIResultCache_AgentID_VendorID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_AgentID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIResultCache_AgentID_PromptEmbedding varbinary(MAX)
    DECLARE @MJAIResultCache_AgentID_PromptRunID uniqueidentifier
    DECLARE cascade_update_MJAIResultCache_AgentID_cursor CURSOR FOR
        SELECT [ID], [AIPromptID], [AIModelID], [RunAt], [PromptText], [ResultText], [Status], [ExpiredOn], [VendorID], [AgentID], [ConfigurationID], [PromptEmbedding], [PromptRunID]
        FROM [${flyway:defaultSchema}].[AIResultCache]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJAIResultCache_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJAIResultCache_AgentID_cursor INTO @MJAIResultCache_AgentIDID, @MJAIResultCache_AgentID_AIPromptID, @MJAIResultCache_AgentID_AIModelID, @MJAIResultCache_AgentID_RunAt, @MJAIResultCache_AgentID_PromptText, @MJAIResultCache_AgentID_ResultText, @MJAIResultCache_AgentID_Status, @MJAIResultCache_AgentID_ExpiredOn, @MJAIResultCache_AgentID_VendorID, @MJAIResultCache_AgentID_AgentID, @MJAIResultCache_AgentID_ConfigurationID, @MJAIResultCache_AgentID_PromptEmbedding, @MJAIResultCache_AgentID_PromptRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIResultCache_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIResultCache] @ID = @MJAIResultCache_AgentIDID, @AIPromptID = @MJAIResultCache_AgentID_AIPromptID, @AIModelID = @MJAIResultCache_AgentID_AIModelID, @RunAt = @MJAIResultCache_AgentID_RunAt, @PromptText = @MJAIResultCache_AgentID_PromptText, @ResultText = @MJAIResultCache_AgentID_ResultText, @Status = @MJAIResultCache_AgentID_Status, @ExpiredOn = @MJAIResultCache_AgentID_ExpiredOn, @VendorID = @MJAIResultCache_AgentID_VendorID, @AgentID_Clear = 1, @AgentID = @MJAIResultCache_AgentID_AgentID, @ConfigurationID = @MJAIResultCache_AgentID_ConfigurationID, @PromptEmbedding = @MJAIResultCache_AgentID_PromptEmbedding, @PromptRunID = @MJAIResultCache_AgentID_PromptRunID

        FETCH NEXT FROM cascade_update_MJAIResultCache_AgentID_cursor INTO @MJAIResultCache_AgentIDID, @MJAIResultCache_AgentID_AIPromptID, @MJAIResultCache_AgentID_AIModelID, @MJAIResultCache_AgentID_RunAt, @MJAIResultCache_AgentID_PromptText, @MJAIResultCache_AgentID_ResultText, @MJAIResultCache_AgentID_Status, @MJAIResultCache_AgentID_ExpiredOn, @MJAIResultCache_AgentID_VendorID, @MJAIResultCache_AgentID_AgentID, @MJAIResultCache_AgentID_ConfigurationID, @MJAIResultCache_AgentID_PromptEmbedding, @MJAIResultCache_AgentID_PromptRunID
    END

    CLOSE cascade_update_MJAIResultCache_AgentID_cursor
    DEALLOCATE cascade_update_MJAIResultCache_AgentID_cursor
    
    -- Cascade delete from AISkillSubAgent using cursor to call spDeleteAISkillSubAgent
    DECLARE @MJAISkillSubAgents_SubAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AISkillSubAgent]
        WHERE [SubAgentID] = @ID
    
    OPEN cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAISkillSubAgents_SubAgentID_cursor INTO @MJAISkillSubAgents_SubAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAISkillSubAgent] @ID = @MJAISkillSubAgents_SubAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAISkillSubAgents_SubAgentID_cursor INTO @MJAISkillSubAgents_SubAgentIDID
    END
    
    CLOSE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    DEALLOCATE cascade_delete_MJAISkillSubAgents_SubAgentID_cursor
    
    -- Cascade update on Action using cursor to call spUpdateAction
    DECLARE @MJActions_CreatedByAgentIDID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CategoryID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_Name nvarchar(425)
    DECLARE @MJActions_CreatedByAgentID_Description nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_Type nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_UserPrompt nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_UserComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_Code nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovalStatus nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovalComments nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_CodeApprovedByUserID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CodeApprovedAt datetimeoffset
    DECLARE @MJActions_CreatedByAgentID_CodeLocked bit
    DECLARE @MJActions_CreatedByAgentID_ForceCodeGeneration bit
    DECLARE @MJActions_CreatedByAgentID_RetentionPeriod int
    DECLARE @MJActions_CreatedByAgentID_Status nvarchar(20)
    DECLARE @MJActions_CreatedByAgentID_DriverClass nvarchar(255)
    DECLARE @MJActions_CreatedByAgentID_ParentID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_IconClass nvarchar(100)
    DECLARE @MJActions_CreatedByAgentID_DefaultCompactPromptID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_Config nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_RuntimeActionConfiguration nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_MaxExecutionTimeMS int
    DECLARE @MJActions_CreatedByAgentID_CreatedByAgentID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CompensationActionID uniqueidentifier
    DECLARE @MJActions_CreatedByAgentID_CompensationInputMapping nvarchar(MAX)
    DECLARE @MJActions_CreatedByAgentID_IsIdempotent bit
    DECLARE cascade_update_MJActions_CreatedByAgentID_cursor CURSOR FOR
        SELECT [ID], [CategoryID], [Name], [Description], [Type], [UserPrompt], [UserComments], [Code], [CodeComments], [CodeApprovalStatus], [CodeApprovalComments], [CodeApprovedByUserID], [CodeApprovedAt], [CodeLocked], [ForceCodeGeneration], [RetentionPeriod], [Status], [DriverClass], [ParentID], [IconClass], [DefaultCompactPromptID], [Config], [RuntimeActionConfiguration], [MaxExecutionTimeMS], [CreatedByAgentID], [CompensationActionID], [CompensationInputMapping], [IsIdempotent]
        FROM [${flyway:defaultSchema}].[Action]
        WHERE [CreatedByAgentID] = @ID

    OPEN cascade_update_MJActions_CreatedByAgentID_cursor
    FETCH NEXT FROM cascade_update_MJActions_CreatedByAgentID_cursor INTO @MJActions_CreatedByAgentIDID, @MJActions_CreatedByAgentID_CategoryID, @MJActions_CreatedByAgentID_Name, @MJActions_CreatedByAgentID_Description, @MJActions_CreatedByAgentID_Type, @MJActions_CreatedByAgentID_UserPrompt, @MJActions_CreatedByAgentID_UserComments, @MJActions_CreatedByAgentID_Code, @MJActions_CreatedByAgentID_CodeComments, @MJActions_CreatedByAgentID_CodeApprovalStatus, @MJActions_CreatedByAgentID_CodeApprovalComments, @MJActions_CreatedByAgentID_CodeApprovedByUserID, @MJActions_CreatedByAgentID_CodeApprovedAt, @MJActions_CreatedByAgentID_CodeLocked, @MJActions_CreatedByAgentID_ForceCodeGeneration, @MJActions_CreatedByAgentID_RetentionPeriod, @MJActions_CreatedByAgentID_Status, @MJActions_CreatedByAgentID_DriverClass, @MJActions_CreatedByAgentID_ParentID, @MJActions_CreatedByAgentID_IconClass, @MJActions_CreatedByAgentID_DefaultCompactPromptID, @MJActions_CreatedByAgentID_Config, @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @MJActions_CreatedByAgentID_CreatedByAgentID, @MJActions_CreatedByAgentID_CompensationActionID, @MJActions_CreatedByAgentID_CompensationInputMapping, @MJActions_CreatedByAgentID_IsIdempotent

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJActions_CreatedByAgentID_CreatedByAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAction] @ID = @MJActions_CreatedByAgentIDID, @CategoryID = @MJActions_CreatedByAgentID_CategoryID, @Name = @MJActions_CreatedByAgentID_Name, @Description = @MJActions_CreatedByAgentID_Description, @Type = @MJActions_CreatedByAgentID_Type, @UserPrompt = @MJActions_CreatedByAgentID_UserPrompt, @UserComments = @MJActions_CreatedByAgentID_UserComments, @Code = @MJActions_CreatedByAgentID_Code, @CodeComments = @MJActions_CreatedByAgentID_CodeComments, @CodeApprovalStatus = @MJActions_CreatedByAgentID_CodeApprovalStatus, @CodeApprovalComments = @MJActions_CreatedByAgentID_CodeApprovalComments, @CodeApprovedByUserID = @MJActions_CreatedByAgentID_CodeApprovedByUserID, @CodeApprovedAt = @MJActions_CreatedByAgentID_CodeApprovedAt, @CodeLocked = @MJActions_CreatedByAgentID_CodeLocked, @ForceCodeGeneration = @MJActions_CreatedByAgentID_ForceCodeGeneration, @RetentionPeriod = @MJActions_CreatedByAgentID_RetentionPeriod, @Status = @MJActions_CreatedByAgentID_Status, @DriverClass = @MJActions_CreatedByAgentID_DriverClass, @ParentID = @MJActions_CreatedByAgentID_ParentID, @IconClass = @MJActions_CreatedByAgentID_IconClass, @DefaultCompactPromptID = @MJActions_CreatedByAgentID_DefaultCompactPromptID, @Config = @MJActions_CreatedByAgentID_Config, @RuntimeActionConfiguration = @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MaxExecutionTimeMS = @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @CreatedByAgentID_Clear = 1, @CreatedByAgentID = @MJActions_CreatedByAgentID_CreatedByAgentID, @CompensationActionID = @MJActions_CreatedByAgentID_CompensationActionID, @CompensationInputMapping = @MJActions_CreatedByAgentID_CompensationInputMapping, @IsIdempotent = @MJActions_CreatedByAgentID_IsIdempotent

        FETCH NEXT FROM cascade_update_MJActions_CreatedByAgentID_cursor INTO @MJActions_CreatedByAgentIDID, @MJActions_CreatedByAgentID_CategoryID, @MJActions_CreatedByAgentID_Name, @MJActions_CreatedByAgentID_Description, @MJActions_CreatedByAgentID_Type, @MJActions_CreatedByAgentID_UserPrompt, @MJActions_CreatedByAgentID_UserComments, @MJActions_CreatedByAgentID_Code, @MJActions_CreatedByAgentID_CodeComments, @MJActions_CreatedByAgentID_CodeApprovalStatus, @MJActions_CreatedByAgentID_CodeApprovalComments, @MJActions_CreatedByAgentID_CodeApprovedByUserID, @MJActions_CreatedByAgentID_CodeApprovedAt, @MJActions_CreatedByAgentID_CodeLocked, @MJActions_CreatedByAgentID_ForceCodeGeneration, @MJActions_CreatedByAgentID_RetentionPeriod, @MJActions_CreatedByAgentID_Status, @MJActions_CreatedByAgentID_DriverClass, @MJActions_CreatedByAgentID_ParentID, @MJActions_CreatedByAgentID_IconClass, @MJActions_CreatedByAgentID_DefaultCompactPromptID, @MJActions_CreatedByAgentID_Config, @MJActions_CreatedByAgentID_RuntimeActionConfiguration, @MJActions_CreatedByAgentID_MaxExecutionTimeMS, @MJActions_CreatedByAgentID_CreatedByAgentID, @MJActions_CreatedByAgentID_CompensationActionID, @MJActions_CreatedByAgentID_CompensationInputMapping, @MJActions_CreatedByAgentID_IsIdempotent
    END

    CLOSE cascade_update_MJActions_CreatedByAgentID_cursor
    DEALLOCATE cascade_update_MJActions_CreatedByAgentID_cursor
    
    -- Cascade delete from AgentChannelParticipant using cursor to call spDeleteAgentChannelParticipant
    DECLARE @MJAgentChannelParticipants_AgentIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentChannelParticipants_AgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentChannelParticipant]
        WHERE [AgentID] = @ID
    
    OPEN cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentChannelParticipants_AgentID_cursor INTO @MJAgentChannelParticipants_AgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentChannelParticipant] @ID = @MJAgentChannelParticipants_AgentIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentChannelParticipants_AgentID_cursor INTO @MJAgentChannelParticipants_AgentIDID
    END
    
    CLOSE cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    DEALLOCATE cascade_delete_MJAgentChannelParticipants_AgentID_cursor
    
    -- Cascade update on ConversationDetail using cursor to call spUpdateConversationDetail
    DECLARE @MJConversationDetails_AgentIDID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ConversationID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ExternalID nvarchar(100)
    DECLARE @MJConversationDetails_AgentID_Role nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_Message nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_Error nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_HiddenToUser bit
    DECLARE @MJConversationDetails_AgentID_UserRating int
    DECLARE @MJConversationDetails_AgentID_UserFeedback nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_ReflectionInsights nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_SummaryOfEarlierConversation nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_UserID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ArtifactID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ArtifactVersionID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_CompletionTime bigint
    DECLARE @MJConversationDetails_AgentID_IsPinned bit
    DECLARE @MJConversationDetails_AgentID_ParentID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_AgentID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_Status nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_SuggestedResponses nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_TestRunID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ResponseForm nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_ActionableCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_AutomaticCommands nvarchar(MAX)
    DECLARE @MJConversationDetails_AgentID_OriginalMessageChanged bit
    DECLARE @MJConversationDetails_AgentID_AgentSessionID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_TurnEndedAt datetimeoffset
    DECLARE @MJConversationDetails_AgentID_UtteranceStartMs int
    DECLARE @MJConversationDetails_AgentID_UtteranceEndMs int
    DECLARE @MJConversationDetails_AgentID_MediaType nvarchar(20)
    DECLARE @MJConversationDetails_AgentID_BranchID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_ReplacedAt datetimeoffset
    DECLARE @MJConversationDetails_AgentID_SourceTypeID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_SourceEntityID uniqueidentifier
    DECLARE @MJConversationDetails_AgentID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJConversationDetails_AgentID_cursor CURSOR FOR
        SELECT [ID], [ConversationID], [ExternalID], [Role], [Message], [Error], [HiddenToUser], [UserRating], [UserFeedback], [ReflectionInsights], [SummaryOfEarlierConversation], [UserID], [ArtifactID], [ArtifactVersionID], [CompletionTime], [IsPinned], [ParentID], [AgentID], [Status], [SuggestedResponses], [TestRunID], [ResponseForm], [ActionableCommands], [AutomaticCommands], [OriginalMessageChanged], [AgentSessionID], [TurnEndedAt], [UtteranceStartMs], [UtteranceEndMs], [MediaType], [BranchID], [ReplacedAt], [SourceTypeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[ConversationDetail]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJConversationDetails_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJConversationDetails_AgentID_cursor INTO @MJConversationDetails_AgentIDID, @MJConversationDetails_AgentID_ConversationID, @MJConversationDetails_AgentID_ExternalID, @MJConversationDetails_AgentID_Role, @MJConversationDetails_AgentID_Message, @MJConversationDetails_AgentID_Error, @MJConversationDetails_AgentID_HiddenToUser, @MJConversationDetails_AgentID_UserRating, @MJConversationDetails_AgentID_UserFeedback, @MJConversationDetails_AgentID_ReflectionInsights, @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @MJConversationDetails_AgentID_UserID, @MJConversationDetails_AgentID_ArtifactID, @MJConversationDetails_AgentID_ArtifactVersionID, @MJConversationDetails_AgentID_CompletionTime, @MJConversationDetails_AgentID_IsPinned, @MJConversationDetails_AgentID_ParentID, @MJConversationDetails_AgentID_AgentID, @MJConversationDetails_AgentID_Status, @MJConversationDetails_AgentID_SuggestedResponses, @MJConversationDetails_AgentID_TestRunID, @MJConversationDetails_AgentID_ResponseForm, @MJConversationDetails_AgentID_ActionableCommands, @MJConversationDetails_AgentID_AutomaticCommands, @MJConversationDetails_AgentID_OriginalMessageChanged, @MJConversationDetails_AgentID_AgentSessionID, @MJConversationDetails_AgentID_TurnEndedAt, @MJConversationDetails_AgentID_UtteranceStartMs, @MJConversationDetails_AgentID_UtteranceEndMs, @MJConversationDetails_AgentID_MediaType, @MJConversationDetails_AgentID_BranchID, @MJConversationDetails_AgentID_ReplacedAt, @MJConversationDetails_AgentID_SourceTypeID, @MJConversationDetails_AgentID_SourceEntityID, @MJConversationDetails_AgentID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversationDetails_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversationDetail] @ID = @MJConversationDetails_AgentIDID, @ConversationID = @MJConversationDetails_AgentID_ConversationID, @ExternalID = @MJConversationDetails_AgentID_ExternalID, @Role = @MJConversationDetails_AgentID_Role, @Message = @MJConversationDetails_AgentID_Message, @Error = @MJConversationDetails_AgentID_Error, @HiddenToUser = @MJConversationDetails_AgentID_HiddenToUser, @UserRating = @MJConversationDetails_AgentID_UserRating, @UserFeedback = @MJConversationDetails_AgentID_UserFeedback, @ReflectionInsights = @MJConversationDetails_AgentID_ReflectionInsights, @SummaryOfEarlierConversation = @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @UserID = @MJConversationDetails_AgentID_UserID, @ArtifactID = @MJConversationDetails_AgentID_ArtifactID, @ArtifactVersionID = @MJConversationDetails_AgentID_ArtifactVersionID, @CompletionTime = @MJConversationDetails_AgentID_CompletionTime, @IsPinned = @MJConversationDetails_AgentID_IsPinned, @ParentID = @MJConversationDetails_AgentID_ParentID, @AgentID_Clear = 1, @AgentID = @MJConversationDetails_AgentID_AgentID, @Status = @MJConversationDetails_AgentID_Status, @SuggestedResponses = @MJConversationDetails_AgentID_SuggestedResponses, @TestRunID = @MJConversationDetails_AgentID_TestRunID, @ResponseForm = @MJConversationDetails_AgentID_ResponseForm, @ActionableCommands = @MJConversationDetails_AgentID_ActionableCommands, @AutomaticCommands = @MJConversationDetails_AgentID_AutomaticCommands, @OriginalMessageChanged = @MJConversationDetails_AgentID_OriginalMessageChanged, @AgentSessionID = @MJConversationDetails_AgentID_AgentSessionID, @TurnEndedAt = @MJConversationDetails_AgentID_TurnEndedAt, @UtteranceStartMs = @MJConversationDetails_AgentID_UtteranceStartMs, @UtteranceEndMs = @MJConversationDetails_AgentID_UtteranceEndMs, @MediaType = @MJConversationDetails_AgentID_MediaType, @BranchID = @MJConversationDetails_AgentID_BranchID, @ReplacedAt = @MJConversationDetails_AgentID_ReplacedAt, @SourceTypeID = @MJConversationDetails_AgentID_SourceTypeID, @SourceEntityID = @MJConversationDetails_AgentID_SourceEntityID, @SourceRecordID = @MJConversationDetails_AgentID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJConversationDetails_AgentID_cursor INTO @MJConversationDetails_AgentIDID, @MJConversationDetails_AgentID_ConversationID, @MJConversationDetails_AgentID_ExternalID, @MJConversationDetails_AgentID_Role, @MJConversationDetails_AgentID_Message, @MJConversationDetails_AgentID_Error, @MJConversationDetails_AgentID_HiddenToUser, @MJConversationDetails_AgentID_UserRating, @MJConversationDetails_AgentID_UserFeedback, @MJConversationDetails_AgentID_ReflectionInsights, @MJConversationDetails_AgentID_SummaryOfEarlierConversation, @MJConversationDetails_AgentID_UserID, @MJConversationDetails_AgentID_ArtifactID, @MJConversationDetails_AgentID_ArtifactVersionID, @MJConversationDetails_AgentID_CompletionTime, @MJConversationDetails_AgentID_IsPinned, @MJConversationDetails_AgentID_ParentID, @MJConversationDetails_AgentID_AgentID, @MJConversationDetails_AgentID_Status, @MJConversationDetails_AgentID_SuggestedResponses, @MJConversationDetails_AgentID_TestRunID, @MJConversationDetails_AgentID_ResponseForm, @MJConversationDetails_AgentID_ActionableCommands, @MJConversationDetails_AgentID_AutomaticCommands, @MJConversationDetails_AgentID_OriginalMessageChanged, @MJConversationDetails_AgentID_AgentSessionID, @MJConversationDetails_AgentID_TurnEndedAt, @MJConversationDetails_AgentID_UtteranceStartMs, @MJConversationDetails_AgentID_UtteranceEndMs, @MJConversationDetails_AgentID_MediaType, @MJConversationDetails_AgentID_BranchID, @MJConversationDetails_AgentID_ReplacedAt, @MJConversationDetails_AgentID_SourceTypeID, @MJConversationDetails_AgentID_SourceEntityID, @MJConversationDetails_AgentID_SourceRecordID
    END

    CLOSE cascade_update_MJConversationDetails_AgentID_cursor
    DEALLOCATE cascade_update_MJConversationDetails_AgentID_cursor
    
    -- Cascade delete from ConversationWidgetInstance using cursor to call spDeleteConversationWidgetInstance
    DECLARE @MJConversationWidgetInstances_PinnedAgentIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [PinnedAgentID] = @ID
    
    OPEN cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor INTO @MJConversationWidgetInstances_PinnedAgentIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationWidgetInstance] @ID = @MJConversationWidgetInstances_PinnedAgentIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor INTO @MJConversationWidgetInstances_PinnedAgentIDID
    END
    
    CLOSE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    DEALLOCATE cascade_delete_MJConversationWidgetInstances_PinnedAgentID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_DefaultAgentIDID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_UserID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ExternalID nvarchar(500)
    DECLARE @MJConversations_DefaultAgentID_Name nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_Description nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_IsArchived bit
    DECLARE @MJConversations_DefaultAgentID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_DefaultAgentID_DataContextID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_Status nvarchar(20)
    DECLARE @MJConversations_DefaultAgentID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ProjectID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_IsPinned bit
    DECLARE @MJConversations_DefaultAgentID_TestRunID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_DefaultAgentID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_EgressID nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_AnchorType nvarchar(30)
    DECLARE @MJConversations_DefaultAgentID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_DefaultAgentID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_DefaultAgentID_IsResolved bit
    DECLARE @MJConversations_DefaultAgentID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_DefaultAgentID_TypeID uniqueidentifier
    DECLARE @MJConversations_DefaultAgentID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_DefaultAgentID_cursor CURSOR FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [DefaultAgentID] = @ID

    OPEN cascade_update_MJConversations_DefaultAgentID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_DefaultAgentID_cursor INTO @MJConversations_DefaultAgentIDID, @MJConversations_DefaultAgentID_UserID, @MJConversations_DefaultAgentID_ExternalID, @MJConversations_DefaultAgentID_Name, @MJConversations_DefaultAgentID_Description, @MJConversations_DefaultAgentID_IsArchived, @MJConversations_DefaultAgentID_LinkedEntityID, @MJConversations_DefaultAgentID_LinkedRecordID, @MJConversations_DefaultAgentID_DataContextID, @MJConversations_DefaultAgentID_Status, @MJConversations_DefaultAgentID_EnvironmentID, @MJConversations_DefaultAgentID_ProjectID, @MJConversations_DefaultAgentID_IsPinned, @MJConversations_DefaultAgentID_TestRunID, @MJConversations_DefaultAgentID_ApplicationScope, @MJConversations_DefaultAgentID_ApplicationID, @MJConversations_DefaultAgentID_DefaultAgentID, @MJConversations_DefaultAgentID_AdditionalData, @MJConversations_DefaultAgentID_RecordingFileID, @MJConversations_DefaultAgentID_EgressID, @MJConversations_DefaultAgentID_VisitorKey, @MJConversations_DefaultAgentID_LastConversationID, @MJConversations_DefaultAgentID_AnchorType, @MJConversations_DefaultAgentID_AnchorKey, @MJConversations_DefaultAgentID_AnchorMetadata, @MJConversations_DefaultAgentID_IsResolved, @MJConversations_DefaultAgentID_ResolvedByUserID, @MJConversations_DefaultAgentID_ResolvedAt, @MJConversations_DefaultAgentID_TypeID, @MJConversations_DefaultAgentID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_DefaultAgentID_DefaultAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_DefaultAgentIDID, @UserID = @MJConversations_DefaultAgentID_UserID, @ExternalID = @MJConversations_DefaultAgentID_ExternalID, @Name = @MJConversations_DefaultAgentID_Name, @Description = @MJConversations_DefaultAgentID_Description, @IsArchived = @MJConversations_DefaultAgentID_IsArchived, @LinkedEntityID = @MJConversations_DefaultAgentID_LinkedEntityID, @LinkedRecordID = @MJConversations_DefaultAgentID_LinkedRecordID, @DataContextID = @MJConversations_DefaultAgentID_DataContextID, @Status = @MJConversations_DefaultAgentID_Status, @EnvironmentID = @MJConversations_DefaultAgentID_EnvironmentID, @ProjectID = @MJConversations_DefaultAgentID_ProjectID, @IsPinned = @MJConversations_DefaultAgentID_IsPinned, @TestRunID = @MJConversations_DefaultAgentID_TestRunID, @ApplicationScope = @MJConversations_DefaultAgentID_ApplicationScope, @ApplicationID = @MJConversations_DefaultAgentID_ApplicationID, @DefaultAgentID_Clear = 1, @DefaultAgentID = @MJConversations_DefaultAgentID_DefaultAgentID, @AdditionalData = @MJConversations_DefaultAgentID_AdditionalData, @RecordingFileID = @MJConversations_DefaultAgentID_RecordingFileID, @EgressID = @MJConversations_DefaultAgentID_EgressID, @VisitorKey = @MJConversations_DefaultAgentID_VisitorKey, @LastConversationID = @MJConversations_DefaultAgentID_LastConversationID, @AnchorType = @MJConversations_DefaultAgentID_AnchorType, @AnchorKey = @MJConversations_DefaultAgentID_AnchorKey, @AnchorMetadata = @MJConversations_DefaultAgentID_AnchorMetadata, @IsResolved = @MJConversations_DefaultAgentID_IsResolved, @ResolvedByUserID = @MJConversations_DefaultAgentID_ResolvedByUserID, @ResolvedAt = @MJConversations_DefaultAgentID_ResolvedAt, @TypeID = @MJConversations_DefaultAgentID_TypeID, @ParentID = @MJConversations_DefaultAgentID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_DefaultAgentID_cursor INTO @MJConversations_DefaultAgentIDID, @MJConversations_DefaultAgentID_UserID, @MJConversations_DefaultAgentID_ExternalID, @MJConversations_DefaultAgentID_Name, @MJConversations_DefaultAgentID_Description, @MJConversations_DefaultAgentID_IsArchived, @MJConversations_DefaultAgentID_LinkedEntityID, @MJConversations_DefaultAgentID_LinkedRecordID, @MJConversations_DefaultAgentID_DataContextID, @MJConversations_DefaultAgentID_Status, @MJConversations_DefaultAgentID_EnvironmentID, @MJConversations_DefaultAgentID_ProjectID, @MJConversations_DefaultAgentID_IsPinned, @MJConversations_DefaultAgentID_TestRunID, @MJConversations_DefaultAgentID_ApplicationScope, @MJConversations_DefaultAgentID_ApplicationID, @MJConversations_DefaultAgentID_DefaultAgentID, @MJConversations_DefaultAgentID_AdditionalData, @MJConversations_DefaultAgentID_RecordingFileID, @MJConversations_DefaultAgentID_EgressID, @MJConversations_DefaultAgentID_VisitorKey, @MJConversations_DefaultAgentID_LastConversationID, @MJConversations_DefaultAgentID_AnchorType, @MJConversations_DefaultAgentID_AnchorKey, @MJConversations_DefaultAgentID_AnchorMetadata, @MJConversations_DefaultAgentID_IsResolved, @MJConversations_DefaultAgentID_ResolvedByUserID, @MJConversations_DefaultAgentID_ResolvedAt, @MJConversations_DefaultAgentID_TypeID, @MJConversations_DefaultAgentID_ParentID
    END

    CLOSE cascade_update_MJConversations_DefaultAgentID_cursor
    DEALLOCATE cascade_update_MJConversations_DefaultAgentID_cursor
    
    -- Cascade update on EntityDocument using cursor to call spUpdateEntityDocument
    DECLARE @MJEntityDocuments_ReasoningAgentIDID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Name nvarchar(250)
    DECLARE @MJEntityDocuments_ReasoningAgentID_TypeID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_EntityID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Status nvarchar(15)
    DECLARE @MJEntityDocuments_ReasoningAgentID_TemplateID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_AIModelID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_VectorIndexID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_Configuration nvarchar(MAX)
    DECLARE @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning bit
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningMode nvarchar(20)
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold numeric(12, 11)
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID uniqueidentifier
    DECLARE @MJEntityDocuments_ReasoningAgentID_AutomationLevel nvarchar(30)
    DECLARE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [TypeID], [EntityID], [VectorDatabaseID], [Status], [TemplateID], [AIModelID], [PotentialMatchThreshold], [AbsoluteMatchThreshold], [VectorIndexID], [Configuration], [EnableLLMReasoning], [ReasoningMode], [ReasoningThreshold], [ReasoningPromptID], [ReasoningAgentID], [AutomationLevel]
        FROM [${flyway:defaultSchema}].[EntityDocument]
        WHERE [ReasoningAgentID] = @ID

    OPEN cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    FETCH NEXT FROM cascade_update_MJEntityDocuments_ReasoningAgentID_cursor INTO @MJEntityDocuments_ReasoningAgentIDID, @MJEntityDocuments_ReasoningAgentID_Name, @MJEntityDocuments_ReasoningAgentID_TypeID, @MJEntityDocuments_ReasoningAgentID_EntityID, @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @MJEntityDocuments_ReasoningAgentID_Status, @MJEntityDocuments_ReasoningAgentID_TemplateID, @MJEntityDocuments_ReasoningAgentID_AIModelID, @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @MJEntityDocuments_ReasoningAgentID_Configuration, @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @MJEntityDocuments_ReasoningAgentID_AutomationLevel

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateEntityDocument] @ID = @MJEntityDocuments_ReasoningAgentIDID, @Name = @MJEntityDocuments_ReasoningAgentID_Name, @TypeID = @MJEntityDocuments_ReasoningAgentID_TypeID, @EntityID = @MJEntityDocuments_ReasoningAgentID_EntityID, @VectorDatabaseID = @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @Status = @MJEntityDocuments_ReasoningAgentID_Status, @TemplateID = @MJEntityDocuments_ReasoningAgentID_TemplateID, @AIModelID = @MJEntityDocuments_ReasoningAgentID_AIModelID, @PotentialMatchThreshold = @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @AbsoluteMatchThreshold = @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @VectorIndexID = @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @Configuration = @MJEntityDocuments_ReasoningAgentID_Configuration, @EnableLLMReasoning = @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @ReasoningMode = @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @ReasoningThreshold = @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @ReasoningPromptID = @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @ReasoningAgentID_Clear = 1, @ReasoningAgentID = @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @AutomationLevel = @MJEntityDocuments_ReasoningAgentID_AutomationLevel

        FETCH NEXT FROM cascade_update_MJEntityDocuments_ReasoningAgentID_cursor INTO @MJEntityDocuments_ReasoningAgentIDID, @MJEntityDocuments_ReasoningAgentID_Name, @MJEntityDocuments_ReasoningAgentID_TypeID, @MJEntityDocuments_ReasoningAgentID_EntityID, @MJEntityDocuments_ReasoningAgentID_VectorDatabaseID, @MJEntityDocuments_ReasoningAgentID_Status, @MJEntityDocuments_ReasoningAgentID_TemplateID, @MJEntityDocuments_ReasoningAgentID_AIModelID, @MJEntityDocuments_ReasoningAgentID_PotentialMatchThreshold, @MJEntityDocuments_ReasoningAgentID_AbsoluteMatchThreshold, @MJEntityDocuments_ReasoningAgentID_VectorIndexID, @MJEntityDocuments_ReasoningAgentID_Configuration, @MJEntityDocuments_ReasoningAgentID_EnableLLMReasoning, @MJEntityDocuments_ReasoningAgentID_ReasoningMode, @MJEntityDocuments_ReasoningAgentID_ReasoningThreshold, @MJEntityDocuments_ReasoningAgentID_ReasoningPromptID, @MJEntityDocuments_ReasoningAgentID_ReasoningAgentID, @MJEntityDocuments_ReasoningAgentID_AutomationLevel
    END

    CLOSE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    DEALLOCATE cascade_update_MJEntityDocuments_ReasoningAgentID_cursor
    
    -- Cascade update on InteractionEvent using cursor to call spUpdateInteractionEvent
    DECLARE @MJInteractionEvents_ActorAgentIDID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_InteractionID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_EventType nvarchar(20)
    DECLARE @MJInteractionEvents_ActorAgentID_OccurredAt datetimeoffset
    DECLARE @MJInteractionEvents_ActorAgentID_ActorUserID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_ActorAgentID uniqueidentifier
    DECLARE @MJInteractionEvents_ActorAgentID_Details nvarchar(MAX)
    DECLARE cascade_update_MJInteractionEvents_ActorAgentID_cursor CURSOR FOR
        SELECT [ID], [InteractionID], [EventType], [OccurredAt], [ActorUserID], [ActorAgentID], [Details]
        FROM [${flyway:defaultSchema}].[InteractionEvent]
        WHERE [ActorAgentID] = @ID

    OPEN cascade_update_MJInteractionEvents_ActorAgentID_cursor
    FETCH NEXT FROM cascade_update_MJInteractionEvents_ActorAgentID_cursor INTO @MJInteractionEvents_ActorAgentIDID, @MJInteractionEvents_ActorAgentID_InteractionID, @MJInteractionEvents_ActorAgentID_EventType, @MJInteractionEvents_ActorAgentID_OccurredAt, @MJInteractionEvents_ActorAgentID_ActorUserID, @MJInteractionEvents_ActorAgentID_ActorAgentID, @MJInteractionEvents_ActorAgentID_Details

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInteractionEvents_ActorAgentID_ActorAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInteractionEvent] @ID = @MJInteractionEvents_ActorAgentIDID, @InteractionID = @MJInteractionEvents_ActorAgentID_InteractionID, @EventType = @MJInteractionEvents_ActorAgentID_EventType, @OccurredAt = @MJInteractionEvents_ActorAgentID_OccurredAt, @ActorUserID = @MJInteractionEvents_ActorAgentID_ActorUserID, @ActorAgentID_Clear = 1, @ActorAgentID = @MJInteractionEvents_ActorAgentID_ActorAgentID, @Details = @MJInteractionEvents_ActorAgentID_Details

        FETCH NEXT FROM cascade_update_MJInteractionEvents_ActorAgentID_cursor INTO @MJInteractionEvents_ActorAgentIDID, @MJInteractionEvents_ActorAgentID_InteractionID, @MJInteractionEvents_ActorAgentID_EventType, @MJInteractionEvents_ActorAgentID_OccurredAt, @MJInteractionEvents_ActorAgentID_ActorUserID, @MJInteractionEvents_ActorAgentID_ActorAgentID, @MJInteractionEvents_ActorAgentID_Details
    END

    CLOSE cascade_update_MJInteractionEvents_ActorAgentID_cursor
    DEALLOCATE cascade_update_MJInteractionEvents_ActorAgentID_cursor
    
    -- Cascade update on InteractionOffer using cursor to call spUpdateInteractionOffer
    DECLARE @MJInteractionOffers_OfferedByAgentIDID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_InteractionID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_TargetUserID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID uniqueidentifier
    DECLARE @MJInteractionOffers_OfferedByAgentID_Mode nvarchar(20)
    DECLARE @MJInteractionOffers_OfferedByAgentID_Status nvarchar(20)
    DECLARE @MJInteractionOffers_OfferedByAgentID_RoomName nvarchar(255)
    DECLARE @MJInteractionOffers_OfferedByAgentID_CallerLabel nvarchar(255)
    DECLARE @MJInteractionOffers_OfferedByAgentID_Summary nvarchar(MAX)
    DECLARE @MJInteractionOffers_OfferedByAgentID_OfferedAt datetimeoffset
    DECLARE @MJInteractionOffers_OfferedByAgentID_ExpiresAt datetimeoffset
    DECLARE @MJInteractionOffers_OfferedByAgentID_RespondedAt datetimeoffset
    DECLARE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor CURSOR FOR
        SELECT [ID], [InteractionID], [TargetUserID], [OfferedByAgentID], [Mode], [Status], [RoomName], [CallerLabel], [Summary], [OfferedAt], [ExpiresAt], [RespondedAt]
        FROM [${flyway:defaultSchema}].[InteractionOffer]
        WHERE [OfferedByAgentID] = @ID

    OPEN cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    FETCH NEXT FROM cascade_update_MJInteractionOffers_OfferedByAgentID_cursor INTO @MJInteractionOffers_OfferedByAgentIDID, @MJInteractionOffers_OfferedByAgentID_InteractionID, @MJInteractionOffers_OfferedByAgentID_TargetUserID, @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @MJInteractionOffers_OfferedByAgentID_Mode, @MJInteractionOffers_OfferedByAgentID_Status, @MJInteractionOffers_OfferedByAgentID_RoomName, @MJInteractionOffers_OfferedByAgentID_CallerLabel, @MJInteractionOffers_OfferedByAgentID_Summary, @MJInteractionOffers_OfferedByAgentID_OfferedAt, @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @MJInteractionOffers_OfferedByAgentID_RespondedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateInteractionOffer] @ID = @MJInteractionOffers_OfferedByAgentIDID, @InteractionID = @MJInteractionOffers_OfferedByAgentID_InteractionID, @TargetUserID = @MJInteractionOffers_OfferedByAgentID_TargetUserID, @OfferedByAgentID_Clear = 1, @OfferedByAgentID = @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @Mode = @MJInteractionOffers_OfferedByAgentID_Mode, @Status = @MJInteractionOffers_OfferedByAgentID_Status, @RoomName = @MJInteractionOffers_OfferedByAgentID_RoomName, @CallerLabel = @MJInteractionOffers_OfferedByAgentID_CallerLabel, @Summary = @MJInteractionOffers_OfferedByAgentID_Summary, @OfferedAt = @MJInteractionOffers_OfferedByAgentID_OfferedAt, @ExpiresAt = @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @RespondedAt = @MJInteractionOffers_OfferedByAgentID_RespondedAt

        FETCH NEXT FROM cascade_update_MJInteractionOffers_OfferedByAgentID_cursor INTO @MJInteractionOffers_OfferedByAgentIDID, @MJInteractionOffers_OfferedByAgentID_InteractionID, @MJInteractionOffers_OfferedByAgentID_TargetUserID, @MJInteractionOffers_OfferedByAgentID_OfferedByAgentID, @MJInteractionOffers_OfferedByAgentID_Mode, @MJInteractionOffers_OfferedByAgentID_Status, @MJInteractionOffers_OfferedByAgentID_RoomName, @MJInteractionOffers_OfferedByAgentID_CallerLabel, @MJInteractionOffers_OfferedByAgentID_Summary, @MJInteractionOffers_OfferedByAgentID_OfferedAt, @MJInteractionOffers_OfferedByAgentID_ExpiresAt, @MJInteractionOffers_OfferedByAgentID_RespondedAt
    END

    CLOSE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    DEALLOCATE cascade_update_MJInteractionOffers_OfferedByAgentID_cursor
    
    -- Cascade update on MeetingParticipant using cursor to call spUpdateMeetingParticipant
    DECLARE @MJMeetingParticipants_AgentIDID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_MeetingID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_UserID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_AgentID uniqueidentifier
    DECLARE @MJMeetingParticipants_AgentID_ExternalName nvarchar(255)
    DECLARE @MJMeetingParticipants_AgentID_ExternalEmail nvarchar(255)
    DECLARE @MJMeetingParticipants_AgentID_ExternalPhone nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_Role nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_InviteStatus nvarchar(20)
    DECLARE @MJMeetingParticipants_AgentID_JoinedAt datetimeoffset
    DECLARE @MJMeetingParticipants_AgentID_LeftAt datetimeoffset
    DECLARE cascade_update_MJMeetingParticipants_AgentID_cursor CURSOR FOR
        SELECT [ID], [MeetingID], [UserID], [AgentID], [ExternalName], [ExternalEmail], [ExternalPhone], [Role], [InviteStatus], [JoinedAt], [LeftAt]
        FROM [${flyway:defaultSchema}].[MeetingParticipant]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJMeetingParticipants_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJMeetingParticipants_AgentID_cursor INTO @MJMeetingParticipants_AgentIDID, @MJMeetingParticipants_AgentID_MeetingID, @MJMeetingParticipants_AgentID_UserID, @MJMeetingParticipants_AgentID_AgentID, @MJMeetingParticipants_AgentID_ExternalName, @MJMeetingParticipants_AgentID_ExternalEmail, @MJMeetingParticipants_AgentID_ExternalPhone, @MJMeetingParticipants_AgentID_Role, @MJMeetingParticipants_AgentID_InviteStatus, @MJMeetingParticipants_AgentID_JoinedAt, @MJMeetingParticipants_AgentID_LeftAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJMeetingParticipants_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateMeetingParticipant] @ID = @MJMeetingParticipants_AgentIDID, @MeetingID = @MJMeetingParticipants_AgentID_MeetingID, @UserID = @MJMeetingParticipants_AgentID_UserID, @AgentID_Clear = 1, @AgentID = @MJMeetingParticipants_AgentID_AgentID, @ExternalName = @MJMeetingParticipants_AgentID_ExternalName, @ExternalEmail = @MJMeetingParticipants_AgentID_ExternalEmail, @ExternalPhone = @MJMeetingParticipants_AgentID_ExternalPhone, @Role = @MJMeetingParticipants_AgentID_Role, @InviteStatus = @MJMeetingParticipants_AgentID_InviteStatus, @JoinedAt = @MJMeetingParticipants_AgentID_JoinedAt, @LeftAt = @MJMeetingParticipants_AgentID_LeftAt

        FETCH NEXT FROM cascade_update_MJMeetingParticipants_AgentID_cursor INTO @MJMeetingParticipants_AgentIDID, @MJMeetingParticipants_AgentID_MeetingID, @MJMeetingParticipants_AgentID_UserID, @MJMeetingParticipants_AgentID_AgentID, @MJMeetingParticipants_AgentID_ExternalName, @MJMeetingParticipants_AgentID_ExternalEmail, @MJMeetingParticipants_AgentID_ExternalPhone, @MJMeetingParticipants_AgentID_Role, @MJMeetingParticipants_AgentID_InviteStatus, @MJMeetingParticipants_AgentID_JoinedAt, @MJMeetingParticipants_AgentID_LeftAt
    END

    CLOSE cascade_update_MJMeetingParticipants_AgentID_cursor
    DEALLOCATE cascade_update_MJMeetingParticipants_AgentID_cursor
    
    -- Cascade update on RecordProcess using cursor to call spUpdateRecordProcess
    DECLARE @MJRecordProcesses_AgentIDID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_Name nvarchar(255)
    DECLARE @MJRecordProcesses_AgentID_Description nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_CategoryID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_EntityID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_Status nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_WorkType nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_ActionID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_AgentID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_PromptID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeType nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_ScopeViewID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeListID uniqueidentifier
    DECLARE @MJRecordProcesses_AgentID_ScopeFilter nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_OnChangeEnabled bit
    DECLARE @MJRecordProcesses_AgentID_OnChangeInvocationType nvarchar(30)
    DECLARE @MJRecordProcesses_AgentID_OnChangeFilter nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_ScheduleEnabled bit
    DECLARE @MJRecordProcesses_AgentID_CronExpression nvarchar(120)
    DECLARE @MJRecordProcesses_AgentID_Timezone nvarchar(100)
    DECLARE @MJRecordProcesses_AgentID_OnDemandEnabled bit
    DECLARE @MJRecordProcesses_AgentID_InputMapping nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_OutputMapping nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_SkipUnchanged bit
    DECLARE @MJRecordProcesses_AgentID_WatermarkStrategy nvarchar(20)
    DECLARE @MJRecordProcesses_AgentID_BatchSize int
    DECLARE @MJRecordProcesses_AgentID_MaxConcurrency int
    DECLARE @MJRecordProcesses_AgentID_Configuration nvarchar(MAX)
    DECLARE @MJRecordProcesses_AgentID_ChallengerConfiguration nvarchar(MAX)
    DECLARE cascade_update_MJRecordProcesses_AgentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [CategoryID], [EntityID], [Status], [WorkType], [ActionID], [AgentID], [PromptID], [ScopeType], [ScopeViewID], [ScopeListID], [ScopeFilter], [OnChangeEnabled], [OnChangeInvocationType], [OnChangeFilter], [ScheduleEnabled], [CronExpression], [Timezone], [OnDemandEnabled], [InputMapping], [OutputMapping], [SkipUnchanged], [WatermarkStrategy], [BatchSize], [MaxConcurrency], [Configuration], [ChallengerConfiguration]
        FROM [${flyway:defaultSchema}].[RecordProcess]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJRecordProcesses_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJRecordProcesses_AgentID_cursor INTO @MJRecordProcesses_AgentIDID, @MJRecordProcesses_AgentID_Name, @MJRecordProcesses_AgentID_Description, @MJRecordProcesses_AgentID_CategoryID, @MJRecordProcesses_AgentID_EntityID, @MJRecordProcesses_AgentID_Status, @MJRecordProcesses_AgentID_WorkType, @MJRecordProcesses_AgentID_ActionID, @MJRecordProcesses_AgentID_AgentID, @MJRecordProcesses_AgentID_PromptID, @MJRecordProcesses_AgentID_ScopeType, @MJRecordProcesses_AgentID_ScopeViewID, @MJRecordProcesses_AgentID_ScopeListID, @MJRecordProcesses_AgentID_ScopeFilter, @MJRecordProcesses_AgentID_OnChangeEnabled, @MJRecordProcesses_AgentID_OnChangeInvocationType, @MJRecordProcesses_AgentID_OnChangeFilter, @MJRecordProcesses_AgentID_ScheduleEnabled, @MJRecordProcesses_AgentID_CronExpression, @MJRecordProcesses_AgentID_Timezone, @MJRecordProcesses_AgentID_OnDemandEnabled, @MJRecordProcesses_AgentID_InputMapping, @MJRecordProcesses_AgentID_OutputMapping, @MJRecordProcesses_AgentID_SkipUnchanged, @MJRecordProcesses_AgentID_WatermarkStrategy, @MJRecordProcesses_AgentID_BatchSize, @MJRecordProcesses_AgentID_MaxConcurrency, @MJRecordProcesses_AgentID_Configuration, @MJRecordProcesses_AgentID_ChallengerConfiguration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRecordProcesses_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRecordProcess] @ID = @MJRecordProcesses_AgentIDID, @Name = @MJRecordProcesses_AgentID_Name, @Description = @MJRecordProcesses_AgentID_Description, @CategoryID = @MJRecordProcesses_AgentID_CategoryID, @EntityID = @MJRecordProcesses_AgentID_EntityID, @Status = @MJRecordProcesses_AgentID_Status, @WorkType = @MJRecordProcesses_AgentID_WorkType, @ActionID = @MJRecordProcesses_AgentID_ActionID, @AgentID_Clear = 1, @AgentID = @MJRecordProcesses_AgentID_AgentID, @PromptID = @MJRecordProcesses_AgentID_PromptID, @ScopeType = @MJRecordProcesses_AgentID_ScopeType, @ScopeViewID = @MJRecordProcesses_AgentID_ScopeViewID, @ScopeListID = @MJRecordProcesses_AgentID_ScopeListID, @ScopeFilter = @MJRecordProcesses_AgentID_ScopeFilter, @OnChangeEnabled = @MJRecordProcesses_AgentID_OnChangeEnabled, @OnChangeInvocationType = @MJRecordProcesses_AgentID_OnChangeInvocationType, @OnChangeFilter = @MJRecordProcesses_AgentID_OnChangeFilter, @ScheduleEnabled = @MJRecordProcesses_AgentID_ScheduleEnabled, @CronExpression = @MJRecordProcesses_AgentID_CronExpression, @Timezone = @MJRecordProcesses_AgentID_Timezone, @OnDemandEnabled = @MJRecordProcesses_AgentID_OnDemandEnabled, @InputMapping = @MJRecordProcesses_AgentID_InputMapping, @OutputMapping = @MJRecordProcesses_AgentID_OutputMapping, @SkipUnchanged = @MJRecordProcesses_AgentID_SkipUnchanged, @WatermarkStrategy = @MJRecordProcesses_AgentID_WatermarkStrategy, @BatchSize = @MJRecordProcesses_AgentID_BatchSize, @MaxConcurrency = @MJRecordProcesses_AgentID_MaxConcurrency, @Configuration = @MJRecordProcesses_AgentID_Configuration, @ChallengerConfiguration = @MJRecordProcesses_AgentID_ChallengerConfiguration

        FETCH NEXT FROM cascade_update_MJRecordProcesses_AgentID_cursor INTO @MJRecordProcesses_AgentIDID, @MJRecordProcesses_AgentID_Name, @MJRecordProcesses_AgentID_Description, @MJRecordProcesses_AgentID_CategoryID, @MJRecordProcesses_AgentID_EntityID, @MJRecordProcesses_AgentID_Status, @MJRecordProcesses_AgentID_WorkType, @MJRecordProcesses_AgentID_ActionID, @MJRecordProcesses_AgentID_AgentID, @MJRecordProcesses_AgentID_PromptID, @MJRecordProcesses_AgentID_ScopeType, @MJRecordProcesses_AgentID_ScopeViewID, @MJRecordProcesses_AgentID_ScopeListID, @MJRecordProcesses_AgentID_ScopeFilter, @MJRecordProcesses_AgentID_OnChangeEnabled, @MJRecordProcesses_AgentID_OnChangeInvocationType, @MJRecordProcesses_AgentID_OnChangeFilter, @MJRecordProcesses_AgentID_ScheduleEnabled, @MJRecordProcesses_AgentID_CronExpression, @MJRecordProcesses_AgentID_Timezone, @MJRecordProcesses_AgentID_OnDemandEnabled, @MJRecordProcesses_AgentID_InputMapping, @MJRecordProcesses_AgentID_OutputMapping, @MJRecordProcesses_AgentID_SkipUnchanged, @MJRecordProcesses_AgentID_WatermarkStrategy, @MJRecordProcesses_AgentID_BatchSize, @MJRecordProcesses_AgentID_MaxConcurrency, @MJRecordProcesses_AgentID_Configuration, @MJRecordProcesses_AgentID_ChallengerConfiguration
    END

    CLOSE cascade_update_MJRecordProcesses_AgentID_cursor
    DEALLOCATE cascade_update_MJRecordProcesses_AgentID_cursor
    
    -- Cascade update on SearchExecutionLog using cursor to call spUpdateSearchExecutionLog
    DECLARE @MJSearchExecutionLogs_AIAgentIDID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_SearchScopeID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_UserID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_AIAgentID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_Query nvarchar(MAX)
    DECLARE @MJSearchExecutionLogs_AIAgentID_TotalDurationMs int
    DECLARE @MJSearchExecutionLogs_AIAgentID_ResultCount int
    DECLARE @MJSearchExecutionLogs_AIAgentID_RerankerName nvarchar(100)
    DECLARE @MJSearchExecutionLogs_AIAgentID_RerankerCostCents decimal(10, 4)
    DECLARE @MJSearchExecutionLogs_AIAgentID_Status nvarchar(20)
    DECLARE @MJSearchExecutionLogs_AIAgentID_FailureReason nvarchar(500)
    DECLARE @MJSearchExecutionLogs_AIAgentID_ProvidersJSON nvarchar(MAX)
    DECLARE @MJSearchExecutionLogs_AIAgentID_AISkillID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID uniqueidentifier
    DECLARE @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON nvarchar(MAX)
    DECLARE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor CURSOR FOR
        SELECT [ID], [SearchScopeID], [UserID], [AIAgentID], [Query], [TotalDurationMs], [ResultCount], [RerankerName], [RerankerCostCents], [Status], [FailureReason], [ProvidersJSON], [AISkillID], [PrimaryScopeRecordID], [ScopeDecisionJSON]
        FROM [${flyway:defaultSchema}].[SearchExecutionLog]
        WHERE [AIAgentID] = @ID

    OPEN cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    FETCH NEXT FROM cascade_update_MJSearchExecutionLogs_AIAgentID_cursor INTO @MJSearchExecutionLogs_AIAgentIDID, @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @MJSearchExecutionLogs_AIAgentID_UserID, @MJSearchExecutionLogs_AIAgentID_AIAgentID, @MJSearchExecutionLogs_AIAgentID_Query, @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @MJSearchExecutionLogs_AIAgentID_ResultCount, @MJSearchExecutionLogs_AIAgentID_RerankerName, @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @MJSearchExecutionLogs_AIAgentID_Status, @MJSearchExecutionLogs_AIAgentID_FailureReason, @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @MJSearchExecutionLogs_AIAgentID_AISkillID, @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJSearchExecutionLogs_AIAgentID_AIAgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateSearchExecutionLog] @ID = @MJSearchExecutionLogs_AIAgentIDID, @SearchScopeID = @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @UserID = @MJSearchExecutionLogs_AIAgentID_UserID, @AIAgentID_Clear = 1, @AIAgentID = @MJSearchExecutionLogs_AIAgentID_AIAgentID, @Query = @MJSearchExecutionLogs_AIAgentID_Query, @TotalDurationMs = @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @ResultCount = @MJSearchExecutionLogs_AIAgentID_ResultCount, @RerankerName = @MJSearchExecutionLogs_AIAgentID_RerankerName, @RerankerCostCents = @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @Status = @MJSearchExecutionLogs_AIAgentID_Status, @FailureReason = @MJSearchExecutionLogs_AIAgentID_FailureReason, @ProvidersJSON = @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @AISkillID = @MJSearchExecutionLogs_AIAgentID_AISkillID, @PrimaryScopeRecordID = @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @ScopeDecisionJSON = @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON

        FETCH NEXT FROM cascade_update_MJSearchExecutionLogs_AIAgentID_cursor INTO @MJSearchExecutionLogs_AIAgentIDID, @MJSearchExecutionLogs_AIAgentID_SearchScopeID, @MJSearchExecutionLogs_AIAgentID_UserID, @MJSearchExecutionLogs_AIAgentID_AIAgentID, @MJSearchExecutionLogs_AIAgentID_Query, @MJSearchExecutionLogs_AIAgentID_TotalDurationMs, @MJSearchExecutionLogs_AIAgentID_ResultCount, @MJSearchExecutionLogs_AIAgentID_RerankerName, @MJSearchExecutionLogs_AIAgentID_RerankerCostCents, @MJSearchExecutionLogs_AIAgentID_Status, @MJSearchExecutionLogs_AIAgentID_FailureReason, @MJSearchExecutionLogs_AIAgentID_ProvidersJSON, @MJSearchExecutionLogs_AIAgentID_AISkillID, @MJSearchExecutionLogs_AIAgentID_PrimaryScopeRecordID, @MJSearchExecutionLogs_AIAgentID_ScopeDecisionJSON
    END

    CLOSE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    DEALLOCATE cascade_update_MJSearchExecutionLogs_AIAgentID_cursor
    
    -- Cascade update on Task using cursor to call spUpdateTask
    DECLARE @MJTasks_AgentIDID uniqueidentifier
    DECLARE @MJTasks_AgentID_ParentID uniqueidentifier
    DECLARE @MJTasks_AgentID_Name nvarchar(255)
    DECLARE @MJTasks_AgentID_Description nvarchar(MAX)
    DECLARE @MJTasks_AgentID_TypeID uniqueidentifier
    DECLARE @MJTasks_AgentID_EnvironmentID uniqueidentifier
    DECLARE @MJTasks_AgentID_ProjectID uniqueidentifier
    DECLARE @MJTasks_AgentID_ConversationDetailID uniqueidentifier
    DECLARE @MJTasks_AgentID_UserID uniqueidentifier
    DECLARE @MJTasks_AgentID_AgentID uniqueidentifier
    DECLARE @MJTasks_AgentID_Status nvarchar(50)
    DECLARE @MJTasks_AgentID_PercentComplete int
    DECLARE @MJTasks_AgentID_DueAt datetimeoffset
    DECLARE @MJTasks_AgentID_StartedAt datetimeoffset
    DECLARE @MJTasks_AgentID_CompletedAt datetimeoffset
    DECLARE @MJTasks_AgentID_InputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentID_OutputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTasks_AgentID_AgentRunID uniqueidentifier
    DECLARE @MJTasks_AgentID_ClaimedBy nvarchar(100)
    DECLARE @MJTasks_AgentID_ClaimExpiresAt datetimeoffset
    DECLARE @MJTasks_AgentID_ActionID uniqueidentifier
    DECLARE @MJTasks_AgentID_StepType nvarchar(20)
    DECLARE @MJTasks_AgentID_PromptID uniqueidentifier
    DECLARE @MJTasks_AgentID_Configuration nvarchar(MAX)
    DECLARE @MJTasks_AgentID_SecurityEnvelope nvarchar(MAX)
    DECLARE @MJTasks_AgentID_CompensatesTaskID uniqueidentifier
    DECLARE @MJTasks_AgentID_CorrelationKey nvarchar(400)
    DECLARE @MJTasks_AgentID_AttemptCount int
    DECLARE @MJTasks_AgentID_NextAttemptAt datetimeoffset
    DECLARE cascade_update_MJTasks_AgentID_cursor CURSOR FOR
        SELECT [ID], [ParentID], [Name], [Description], [TypeID], [EnvironmentID], [ProjectID], [ConversationDetailID], [UserID], [AgentID], [Status], [PercentComplete], [DueAt], [StartedAt], [CompletedAt], [InputPayload], [OutputPayload], [ErrorMessage], [AgentRunID], [ClaimedBy], [ClaimExpiresAt], [ActionID], [StepType], [PromptID], [Configuration], [SecurityEnvelope], [CompensatesTaskID], [CorrelationKey], [AttemptCount], [NextAttemptAt]
        FROM [${flyway:defaultSchema}].[Task]
        WHERE [AgentID] = @ID

    OPEN cascade_update_MJTasks_AgentID_cursor
    FETCH NEXT FROM cascade_update_MJTasks_AgentID_cursor INTO @MJTasks_AgentIDID, @MJTasks_AgentID_ParentID, @MJTasks_AgentID_Name, @MJTasks_AgentID_Description, @MJTasks_AgentID_TypeID, @MJTasks_AgentID_EnvironmentID, @MJTasks_AgentID_ProjectID, @MJTasks_AgentID_ConversationDetailID, @MJTasks_AgentID_UserID, @MJTasks_AgentID_AgentID, @MJTasks_AgentID_Status, @MJTasks_AgentID_PercentComplete, @MJTasks_AgentID_DueAt, @MJTasks_AgentID_StartedAt, @MJTasks_AgentID_CompletedAt, @MJTasks_AgentID_InputPayload, @MJTasks_AgentID_OutputPayload, @MJTasks_AgentID_ErrorMessage, @MJTasks_AgentID_AgentRunID, @MJTasks_AgentID_ClaimedBy, @MJTasks_AgentID_ClaimExpiresAt, @MJTasks_AgentID_ActionID, @MJTasks_AgentID_StepType, @MJTasks_AgentID_PromptID, @MJTasks_AgentID_Configuration, @MJTasks_AgentID_SecurityEnvelope, @MJTasks_AgentID_CompensatesTaskID, @MJTasks_AgentID_CorrelationKey, @MJTasks_AgentID_AttemptCount, @MJTasks_AgentID_NextAttemptAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTasks_AgentID_AgentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTask] @ID = @MJTasks_AgentIDID, @ParentID = @MJTasks_AgentID_ParentID, @Name = @MJTasks_AgentID_Name, @Description = @MJTasks_AgentID_Description, @TypeID = @MJTasks_AgentID_TypeID, @EnvironmentID = @MJTasks_AgentID_EnvironmentID, @ProjectID = @MJTasks_AgentID_ProjectID, @ConversationDetailID = @MJTasks_AgentID_ConversationDetailID, @UserID = @MJTasks_AgentID_UserID, @AgentID_Clear = 1, @AgentID = @MJTasks_AgentID_AgentID, @Status = @MJTasks_AgentID_Status, @PercentComplete = @MJTasks_AgentID_PercentComplete, @DueAt = @MJTasks_AgentID_DueAt, @StartedAt = @MJTasks_AgentID_StartedAt, @CompletedAt = @MJTasks_AgentID_CompletedAt, @InputPayload = @MJTasks_AgentID_InputPayload, @OutputPayload = @MJTasks_AgentID_OutputPayload, @ErrorMessage = @MJTasks_AgentID_ErrorMessage, @AgentRunID = @MJTasks_AgentID_AgentRunID, @ClaimedBy = @MJTasks_AgentID_ClaimedBy, @ClaimExpiresAt = @MJTasks_AgentID_ClaimExpiresAt, @ActionID = @MJTasks_AgentID_ActionID, @StepType = @MJTasks_AgentID_StepType, @PromptID = @MJTasks_AgentID_PromptID, @Configuration = @MJTasks_AgentID_Configuration, @SecurityEnvelope = @MJTasks_AgentID_SecurityEnvelope, @CompensatesTaskID = @MJTasks_AgentID_CompensatesTaskID, @CorrelationKey = @MJTasks_AgentID_CorrelationKey, @AttemptCount = @MJTasks_AgentID_AttemptCount, @NextAttemptAt = @MJTasks_AgentID_NextAttemptAt

        FETCH NEXT FROM cascade_update_MJTasks_AgentID_cursor INTO @MJTasks_AgentIDID, @MJTasks_AgentID_ParentID, @MJTasks_AgentID_Name, @MJTasks_AgentID_Description, @MJTasks_AgentID_TypeID, @MJTasks_AgentID_EnvironmentID, @MJTasks_AgentID_ProjectID, @MJTasks_AgentID_ConversationDetailID, @MJTasks_AgentID_UserID, @MJTasks_AgentID_AgentID, @MJTasks_AgentID_Status, @MJTasks_AgentID_PercentComplete, @MJTasks_AgentID_DueAt, @MJTasks_AgentID_StartedAt, @MJTasks_AgentID_CompletedAt, @MJTasks_AgentID_InputPayload, @MJTasks_AgentID_OutputPayload, @MJTasks_AgentID_ErrorMessage, @MJTasks_AgentID_AgentRunID, @MJTasks_AgentID_ClaimedBy, @MJTasks_AgentID_ClaimExpiresAt, @MJTasks_AgentID_ActionID, @MJTasks_AgentID_StepType, @MJTasks_AgentID_PromptID, @MJTasks_AgentID_Configuration, @MJTasks_AgentID_SecurityEnvelope, @MJTasks_AgentID_CompensatesTaskID, @MJTasks_AgentID_CorrelationKey, @MJTasks_AgentID_AttemptCount, @MJTasks_AgentID_NextAttemptAt
    END

    CLOSE cascade_update_MJTasks_AgentID_cursor
    DEALLOCATE cascade_update_MJTasks_AgentID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgent]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Agents */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgent] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Applications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Applications
-- Item: spDeleteApplication
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Application
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteApplication]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteApplication];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteApplication]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade delete from ApplicationEntity using cursor to call spDeleteApplicationEntity
    DECLARE @MJApplicationEntities_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationEntities_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationEntity]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationEntities_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationEntities_ApplicationID_cursor INTO @MJApplicationEntities_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationEntity] @ID = @MJApplicationEntities_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationEntities_ApplicationID_cursor INTO @MJApplicationEntities_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationEntities_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationEntities_ApplicationID_cursor
    
    -- Cascade delete from ApplicationRole using cursor to call spDeleteApplicationRole
    DECLARE @MJApplicationRoles_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationRoles_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationRole]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationRoles_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationRoles_ApplicationID_cursor INTO @MJApplicationRoles_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationRole] @ID = @MJApplicationRoles_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationRoles_ApplicationID_cursor INTO @MJApplicationRoles_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationRoles_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationRoles_ApplicationID_cursor
    
    -- Cascade delete from ApplicationSetting using cursor to call spDeleteApplicationSetting
    DECLARE @MJApplicationSettings_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationSettings_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationSetting]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationSettings_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationSettings_ApplicationID_cursor INTO @MJApplicationSettings_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationSetting] @ID = @MJApplicationSettings_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationSettings_ApplicationID_cursor INTO @MJApplicationSettings_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationSettings_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationSettings_ApplicationID_cursor
    
    -- Cascade update on Component using cursor to call spUpdateComponent
    DECLARE @MJComponents_ApplicationIDID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_Namespace nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_Name nvarchar(500)
    DECLARE @MJComponents_ApplicationID_Version nvarchar(50)
    DECLARE @MJComponents_ApplicationID_VersionSequence int
    DECLARE @MJComponents_ApplicationID_Title nvarchar(1000)
    DECLARE @MJComponents_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_Type nvarchar(255)
    DECLARE @MJComponents_ApplicationID_Status nvarchar(50)
    DECLARE @MJComponents_ApplicationID_DeveloperName nvarchar(255)
    DECLARE @MJComponents_ApplicationID_DeveloperEmail nvarchar(255)
    DECLARE @MJComponents_ApplicationID_DeveloperOrganization nvarchar(255)
    DECLARE @MJComponents_ApplicationID_SourceRegistryID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_ReplicatedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_LastSyncedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_Specification nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVector nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVector nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_HasCustomProps bit
    DECLARE @MJComponents_ApplicationID_HasCustomEvents bit
    DECLARE @MJComponents_ApplicationID_RequiresData bit
    DECLARE @MJComponents_ApplicationID_DependencyCount int
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_HasRequiredCustomProps bit
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary varbinary(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVectorBinary varbinary(MAX)
    DECLARE @MJComponents_ApplicationID_ApprovalStatus nvarchar(20)
    DECLARE @MJComponents_ApplicationID_ApprovalComments nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_ApprovedByUserID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_ApprovedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_ApprovedFingerprint nvarchar(100)
    DECLARE @MJComponents_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_DriverClass nvarchar(255)
    DECLARE @MJComponents_ApplicationID_ExecutionMode nvarchar(20)
    DECLARE @MJComponents_ApplicationID_Icon nvarchar(100)
    DECLARE @MJComponents_ApplicationID_Category nvarchar(100)
    DECLARE @MJComponents_ApplicationID_SupportedSurfaces nvarchar(255)
    DECLARE cascade_update_MJComponents_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Namespace], [Name], [Version], [VersionSequence], [Title], [Description], [Type], [Status], [DeveloperName], [DeveloperEmail], [DeveloperOrganization], [SourceRegistryID], [ReplicatedAt], [LastSyncedAt], [Specification], [FunctionalRequirements], [TechnicalDesign], [FunctionalRequirementsVector], [TechnicalDesignVector], [HasCustomProps], [HasCustomEvents], [RequiresData], [DependencyCount], [TechnicalDesignVectorEmbeddingModelID], [FunctionalRequirementsVectorEmbeddingModelID], [HasRequiredCustomProps], [FunctionalRequirementsVectorBinary], [TechnicalDesignVectorBinary], [ApprovalStatus], [ApprovalComments], [ApprovedByUserID], [ApprovedAt], [ApprovedFingerprint], [ApplicationID], [DriverClass], [ExecutionMode], [Icon], [Category], [SupportedSurfaces]
        FROM [${flyway:defaultSchema}].[Component]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJComponents_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJComponents_ApplicationID_cursor INTO @MJComponents_ApplicationIDID, @MJComponents_ApplicationID_Namespace, @MJComponents_ApplicationID_Name, @MJComponents_ApplicationID_Version, @MJComponents_ApplicationID_VersionSequence, @MJComponents_ApplicationID_Title, @MJComponents_ApplicationID_Description, @MJComponents_ApplicationID_Type, @MJComponents_ApplicationID_Status, @MJComponents_ApplicationID_DeveloperName, @MJComponents_ApplicationID_DeveloperEmail, @MJComponents_ApplicationID_DeveloperOrganization, @MJComponents_ApplicationID_SourceRegistryID, @MJComponents_ApplicationID_ReplicatedAt, @MJComponents_ApplicationID_LastSyncedAt, @MJComponents_ApplicationID_Specification, @MJComponents_ApplicationID_FunctionalRequirements, @MJComponents_ApplicationID_TechnicalDesign, @MJComponents_ApplicationID_FunctionalRequirementsVector, @MJComponents_ApplicationID_TechnicalDesignVector, @MJComponents_ApplicationID_HasCustomProps, @MJComponents_ApplicationID_HasCustomEvents, @MJComponents_ApplicationID_RequiresData, @MJComponents_ApplicationID_DependencyCount, @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @MJComponents_ApplicationID_HasRequiredCustomProps, @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @MJComponents_ApplicationID_ApprovalStatus, @MJComponents_ApplicationID_ApprovalComments, @MJComponents_ApplicationID_ApprovedByUserID, @MJComponents_ApplicationID_ApprovedAt, @MJComponents_ApplicationID_ApprovedFingerprint, @MJComponents_ApplicationID_ApplicationID, @MJComponents_ApplicationID_DriverClass, @MJComponents_ApplicationID_ExecutionMode, @MJComponents_ApplicationID_Icon, @MJComponents_ApplicationID_Category, @MJComponents_ApplicationID_SupportedSurfaces

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJComponents_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateComponent] @ID = @MJComponents_ApplicationIDID, @Namespace = @MJComponents_ApplicationID_Namespace, @Name = @MJComponents_ApplicationID_Name, @Version = @MJComponents_ApplicationID_Version, @VersionSequence = @MJComponents_ApplicationID_VersionSequence, @Title = @MJComponents_ApplicationID_Title, @Description = @MJComponents_ApplicationID_Description, @Type = @MJComponents_ApplicationID_Type, @Status = @MJComponents_ApplicationID_Status, @DeveloperName = @MJComponents_ApplicationID_DeveloperName, @DeveloperEmail = @MJComponents_ApplicationID_DeveloperEmail, @DeveloperOrganization = @MJComponents_ApplicationID_DeveloperOrganization, @SourceRegistryID = @MJComponents_ApplicationID_SourceRegistryID, @ReplicatedAt = @MJComponents_ApplicationID_ReplicatedAt, @LastSyncedAt = @MJComponents_ApplicationID_LastSyncedAt, @Specification = @MJComponents_ApplicationID_Specification, @FunctionalRequirements = @MJComponents_ApplicationID_FunctionalRequirements, @TechnicalDesign = @MJComponents_ApplicationID_TechnicalDesign, @FunctionalRequirementsVector = @MJComponents_ApplicationID_FunctionalRequirementsVector, @TechnicalDesignVector = @MJComponents_ApplicationID_TechnicalDesignVector, @HasCustomProps = @MJComponents_ApplicationID_HasCustomProps, @HasCustomEvents = @MJComponents_ApplicationID_HasCustomEvents, @RequiresData = @MJComponents_ApplicationID_RequiresData, @DependencyCount = @MJComponents_ApplicationID_DependencyCount, @TechnicalDesignVectorEmbeddingModelID = @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @FunctionalRequirementsVectorEmbeddingModelID = @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @HasRequiredCustomProps = @MJComponents_ApplicationID_HasRequiredCustomProps, @FunctionalRequirementsVectorBinary = @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @TechnicalDesignVectorBinary = @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @ApprovalStatus = @MJComponents_ApplicationID_ApprovalStatus, @ApprovalComments = @MJComponents_ApplicationID_ApprovalComments, @ApprovedByUserID = @MJComponents_ApplicationID_ApprovedByUserID, @ApprovedAt = @MJComponents_ApplicationID_ApprovedAt, @ApprovedFingerprint = @MJComponents_ApplicationID_ApprovedFingerprint, @ApplicationID_Clear = 1, @ApplicationID = @MJComponents_ApplicationID_ApplicationID, @DriverClass = @MJComponents_ApplicationID_DriverClass, @ExecutionMode = @MJComponents_ApplicationID_ExecutionMode, @Icon = @MJComponents_ApplicationID_Icon, @Category = @MJComponents_ApplicationID_Category, @SupportedSurfaces = @MJComponents_ApplicationID_SupportedSurfaces

        FETCH NEXT FROM cascade_update_MJComponents_ApplicationID_cursor INTO @MJComponents_ApplicationIDID, @MJComponents_ApplicationID_Namespace, @MJComponents_ApplicationID_Name, @MJComponents_ApplicationID_Version, @MJComponents_ApplicationID_VersionSequence, @MJComponents_ApplicationID_Title, @MJComponents_ApplicationID_Description, @MJComponents_ApplicationID_Type, @MJComponents_ApplicationID_Status, @MJComponents_ApplicationID_DeveloperName, @MJComponents_ApplicationID_DeveloperEmail, @MJComponents_ApplicationID_DeveloperOrganization, @MJComponents_ApplicationID_SourceRegistryID, @MJComponents_ApplicationID_ReplicatedAt, @MJComponents_ApplicationID_LastSyncedAt, @MJComponents_ApplicationID_Specification, @MJComponents_ApplicationID_FunctionalRequirements, @MJComponents_ApplicationID_TechnicalDesign, @MJComponents_ApplicationID_FunctionalRequirementsVector, @MJComponents_ApplicationID_TechnicalDesignVector, @MJComponents_ApplicationID_HasCustomProps, @MJComponents_ApplicationID_HasCustomEvents, @MJComponents_ApplicationID_RequiresData, @MJComponents_ApplicationID_DependencyCount, @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @MJComponents_ApplicationID_HasRequiredCustomProps, @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @MJComponents_ApplicationID_ApprovalStatus, @MJComponents_ApplicationID_ApprovalComments, @MJComponents_ApplicationID_ApprovedByUserID, @MJComponents_ApplicationID_ApprovedAt, @MJComponents_ApplicationID_ApprovedFingerprint, @MJComponents_ApplicationID_ApplicationID, @MJComponents_ApplicationID_DriverClass, @MJComponents_ApplicationID_ExecutionMode, @MJComponents_ApplicationID_Icon, @MJComponents_ApplicationID_Category, @MJComponents_ApplicationID_SupportedSurfaces
    END

    CLOSE cascade_update_MJComponents_ApplicationID_cursor
    DEALLOCATE cascade_update_MJComponents_ApplicationID_cursor
    
    -- Cascade delete from ConversationWidgetInstance using cursor to call spDeleteConversationWidgetInstance
    DECLARE @MJConversationWidgetInstances_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor INTO @MJConversationWidgetInstances_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationWidgetInstance] @ID = @MJConversationWidgetInstances_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor INTO @MJConversationWidgetInstances_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_ApplicationIDID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_UserID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ExternalID nvarchar(500)
    DECLARE @MJConversations_ApplicationID_Name nvarchar(255)
    DECLARE @MJConversations_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_IsArchived bit
    DECLARE @MJConversations_ApplicationID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_ApplicationID_DataContextID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_Status nvarchar(20)
    DECLARE @MJConversations_ApplicationID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ProjectID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_IsPinned bit
    DECLARE @MJConversations_ApplicationID_TestRunID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_EgressID nvarchar(255)
    DECLARE @MJConversations_ApplicationID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_ApplicationID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_AnchorType nvarchar(30)
    DECLARE @MJConversations_ApplicationID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_ApplicationID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_IsResolved bit
    DECLARE @MJConversations_ApplicationID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_ApplicationID_TypeID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJConversations_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_ApplicationID_cursor INTO @MJConversations_ApplicationIDID, @MJConversations_ApplicationID_UserID, @MJConversations_ApplicationID_ExternalID, @MJConversations_ApplicationID_Name, @MJConversations_ApplicationID_Description, @MJConversations_ApplicationID_IsArchived, @MJConversations_ApplicationID_LinkedEntityID, @MJConversations_ApplicationID_LinkedRecordID, @MJConversations_ApplicationID_DataContextID, @MJConversations_ApplicationID_Status, @MJConversations_ApplicationID_EnvironmentID, @MJConversations_ApplicationID_ProjectID, @MJConversations_ApplicationID_IsPinned, @MJConversations_ApplicationID_TestRunID, @MJConversations_ApplicationID_ApplicationScope, @MJConversations_ApplicationID_ApplicationID, @MJConversations_ApplicationID_DefaultAgentID, @MJConversations_ApplicationID_AdditionalData, @MJConversations_ApplicationID_RecordingFileID, @MJConversations_ApplicationID_EgressID, @MJConversations_ApplicationID_VisitorKey, @MJConversations_ApplicationID_LastConversationID, @MJConversations_ApplicationID_AnchorType, @MJConversations_ApplicationID_AnchorKey, @MJConversations_ApplicationID_AnchorMetadata, @MJConversations_ApplicationID_IsResolved, @MJConversations_ApplicationID_ResolvedByUserID, @MJConversations_ApplicationID_ResolvedAt, @MJConversations_ApplicationID_TypeID, @MJConversations_ApplicationID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_ApplicationIDID, @UserID = @MJConversations_ApplicationID_UserID, @ExternalID = @MJConversations_ApplicationID_ExternalID, @Name = @MJConversations_ApplicationID_Name, @Description = @MJConversations_ApplicationID_Description, @IsArchived = @MJConversations_ApplicationID_IsArchived, @LinkedEntityID = @MJConversations_ApplicationID_LinkedEntityID, @LinkedRecordID = @MJConversations_ApplicationID_LinkedRecordID, @DataContextID = @MJConversations_ApplicationID_DataContextID, @Status = @MJConversations_ApplicationID_Status, @EnvironmentID = @MJConversations_ApplicationID_EnvironmentID, @ProjectID = @MJConversations_ApplicationID_ProjectID, @IsPinned = @MJConversations_ApplicationID_IsPinned, @TestRunID = @MJConversations_ApplicationID_TestRunID, @ApplicationScope = @MJConversations_ApplicationID_ApplicationScope, @ApplicationID_Clear = 1, @ApplicationID = @MJConversations_ApplicationID_ApplicationID, @DefaultAgentID = @MJConversations_ApplicationID_DefaultAgentID, @AdditionalData = @MJConversations_ApplicationID_AdditionalData, @RecordingFileID = @MJConversations_ApplicationID_RecordingFileID, @EgressID = @MJConversations_ApplicationID_EgressID, @VisitorKey = @MJConversations_ApplicationID_VisitorKey, @LastConversationID = @MJConversations_ApplicationID_LastConversationID, @AnchorType = @MJConversations_ApplicationID_AnchorType, @AnchorKey = @MJConversations_ApplicationID_AnchorKey, @AnchorMetadata = @MJConversations_ApplicationID_AnchorMetadata, @IsResolved = @MJConversations_ApplicationID_IsResolved, @ResolvedByUserID = @MJConversations_ApplicationID_ResolvedByUserID, @ResolvedAt = @MJConversations_ApplicationID_ResolvedAt, @TypeID = @MJConversations_ApplicationID_TypeID, @ParentID = @MJConversations_ApplicationID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_ApplicationID_cursor INTO @MJConversations_ApplicationIDID, @MJConversations_ApplicationID_UserID, @MJConversations_ApplicationID_ExternalID, @MJConversations_ApplicationID_Name, @MJConversations_ApplicationID_Description, @MJConversations_ApplicationID_IsArchived, @MJConversations_ApplicationID_LinkedEntityID, @MJConversations_ApplicationID_LinkedRecordID, @MJConversations_ApplicationID_DataContextID, @MJConversations_ApplicationID_Status, @MJConversations_ApplicationID_EnvironmentID, @MJConversations_ApplicationID_ProjectID, @MJConversations_ApplicationID_IsPinned, @MJConversations_ApplicationID_TestRunID, @MJConversations_ApplicationID_ApplicationScope, @MJConversations_ApplicationID_ApplicationID, @MJConversations_ApplicationID_DefaultAgentID, @MJConversations_ApplicationID_AdditionalData, @MJConversations_ApplicationID_RecordingFileID, @MJConversations_ApplicationID_EgressID, @MJConversations_ApplicationID_VisitorKey, @MJConversations_ApplicationID_LastConversationID, @MJConversations_ApplicationID_AnchorType, @MJConversations_ApplicationID_AnchorKey, @MJConversations_ApplicationID_AnchorMetadata, @MJConversations_ApplicationID_IsResolved, @MJConversations_ApplicationID_ResolvedByUserID, @MJConversations_ApplicationID_ResolvedAt, @MJConversations_ApplicationID_TypeID, @MJConversations_ApplicationID_ParentID
    END

    CLOSE cascade_update_MJConversations_ApplicationID_cursor
    DEALLOCATE cascade_update_MJConversations_ApplicationID_cursor
    
    -- Cascade delete from DashboardUserPreference using cursor to call spDeleteDashboardUserPreference
    DECLARE @MJDashboardUserPreferences_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[DashboardUserPreference]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor INTO @MJDashboardUserPreferences_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteDashboardUserPreference] @ID = @MJDashboardUserPreferences_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor INTO @MJDashboardUserPreferences_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    
    -- Cascade update on Dashboard using cursor to call spUpdateDashboard
    DECLARE @MJDashboards_ApplicationIDID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_Name nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_UserID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_CategoryID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_UIConfigDetails nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_Type nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_Thumbnail nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_Scope nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_DriverClass nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_Code nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_EnvironmentID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_ApprovalStatus nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_ApprovalComments nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_ApprovedByUserID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_ApprovedAt datetimeoffset
    DECLARE @MJDashboards_ApplicationID_ApprovedFingerprint nvarchar(100)
    DECLARE cascade_update_MJDashboards_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [UserID], [CategoryID], [UIConfigDetails], [Type], [Thumbnail], [Scope], [ApplicationID], [DriverClass], [Code], [EnvironmentID], [ApprovalStatus], [ApprovalComments], [ApprovedByUserID], [ApprovedAt], [ApprovedFingerprint]
        FROM [${flyway:defaultSchema}].[Dashboard]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJDashboards_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJDashboards_ApplicationID_cursor INTO @MJDashboards_ApplicationIDID, @MJDashboards_ApplicationID_Name, @MJDashboards_ApplicationID_Description, @MJDashboards_ApplicationID_UserID, @MJDashboards_ApplicationID_CategoryID, @MJDashboards_ApplicationID_UIConfigDetails, @MJDashboards_ApplicationID_Type, @MJDashboards_ApplicationID_Thumbnail, @MJDashboards_ApplicationID_Scope, @MJDashboards_ApplicationID_ApplicationID, @MJDashboards_ApplicationID_DriverClass, @MJDashboards_ApplicationID_Code, @MJDashboards_ApplicationID_EnvironmentID, @MJDashboards_ApplicationID_ApprovalStatus, @MJDashboards_ApplicationID_ApprovalComments, @MJDashboards_ApplicationID_ApprovedByUserID, @MJDashboards_ApplicationID_ApprovedAt, @MJDashboards_ApplicationID_ApprovedFingerprint

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDashboards_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDashboard] @ID = @MJDashboards_ApplicationIDID, @Name = @MJDashboards_ApplicationID_Name, @Description = @MJDashboards_ApplicationID_Description, @UserID = @MJDashboards_ApplicationID_UserID, @CategoryID = @MJDashboards_ApplicationID_CategoryID, @UIConfigDetails = @MJDashboards_ApplicationID_UIConfigDetails, @Type = @MJDashboards_ApplicationID_Type, @Thumbnail = @MJDashboards_ApplicationID_Thumbnail, @Scope = @MJDashboards_ApplicationID_Scope, @ApplicationID_Clear = 1, @ApplicationID = @MJDashboards_ApplicationID_ApplicationID, @DriverClass = @MJDashboards_ApplicationID_DriverClass, @Code = @MJDashboards_ApplicationID_Code, @EnvironmentID = @MJDashboards_ApplicationID_EnvironmentID, @ApprovalStatus = @MJDashboards_ApplicationID_ApprovalStatus, @ApprovalComments = @MJDashboards_ApplicationID_ApprovalComments, @ApprovedByUserID = @MJDashboards_ApplicationID_ApprovedByUserID, @ApprovedAt = @MJDashboards_ApplicationID_ApprovedAt, @ApprovedFingerprint = @MJDashboards_ApplicationID_ApprovedFingerprint

        FETCH NEXT FROM cascade_update_MJDashboards_ApplicationID_cursor INTO @MJDashboards_ApplicationIDID, @MJDashboards_ApplicationID_Name, @MJDashboards_ApplicationID_Description, @MJDashboards_ApplicationID_UserID, @MJDashboards_ApplicationID_CategoryID, @MJDashboards_ApplicationID_UIConfigDetails, @MJDashboards_ApplicationID_Type, @MJDashboards_ApplicationID_Thumbnail, @MJDashboards_ApplicationID_Scope, @MJDashboards_ApplicationID_ApplicationID, @MJDashboards_ApplicationID_DriverClass, @MJDashboards_ApplicationID_Code, @MJDashboards_ApplicationID_EnvironmentID, @MJDashboards_ApplicationID_ApprovalStatus, @MJDashboards_ApplicationID_ApprovalComments, @MJDashboards_ApplicationID_ApprovedByUserID, @MJDashboards_ApplicationID_ApprovedAt, @MJDashboards_ApplicationID_ApprovedFingerprint
    END

    CLOSE cascade_update_MJDashboards_ApplicationID_cursor
    DEALLOCATE cascade_update_MJDashboards_ApplicationID_cursor
    
    -- Cascade delete from MagicLinkInviteApplication using cursor to call spDeleteMagicLinkInviteApplication
    DECLARE @MJMagicLinkInviteApplications_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInviteApplication]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor INTO @MJMagicLinkInviteApplications_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMagicLinkInviteApplication] @ID = @MJMagicLinkInviteApplications_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor INTO @MJMagicLinkInviteApplications_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    
    -- Cascade delete from MagicLinkInvite using cursor to call spDeleteMagicLinkInvite
    DECLARE @MJMagicLinkInvites_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMagicLinkInvites_ApplicationID_cursor INTO @MJMagicLinkInvites_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMagicLinkInvite] @ID = @MJMagicLinkInvites_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMagicLinkInvites_ApplicationID_cursor INTO @MJMagicLinkInvites_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    
    -- Cascade delete from MetadataOverride using cursor to call spDeleteMetadataOverride
    DECLARE @MJMetadataOverrides_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMetadataOverrides_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MetadataOverride]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMetadataOverrides_ApplicationID_cursor INTO @MJMetadataOverrides_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMetadataOverride] @ID = @MJMetadataOverrides_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMetadataOverrides_ApplicationID_cursor INTO @MJMetadataOverrides_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    
    -- Cascade delete from UserApplication using cursor to call spDeleteUserApplication
    DECLARE @MJUserApplications_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJUserApplications_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[UserApplication]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJUserApplications_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJUserApplications_ApplicationID_cursor INTO @MJUserApplications_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteUserApplication] @ID = @MJUserApplications_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJUserApplications_ApplicationID_cursor INTO @MJUserApplications_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJUserApplications_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJUserApplications_ApplicationID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[Application]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Applications */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 3 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9ac5166a-0647-4827-a456-95dcc5767b08' OR (EntityID = '1615C276-3021-4A0B-B2E8-0121273577E8' AND Name = 'LinkedRecordUUID')) BEGIN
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
            '9ac5166a-0647-4827-a456-95dcc5767b08',
            '1615C276-3021-4A0B-B2E8-0121273577E8', -- Entity: MJ: Agent Channels
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1615C276-3021-4A0B-B2E8-0121273577E8'),
            'LinkedRecordUUID',
            'Linked Record UUID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c969fb8d-c4dd-46e0-abaa-a1c8571b423f' OR (EntityID = '02E26617-130C-4A5A-B4D2-76F06F01C6A1' AND Name = 'LinkedRecordUUID')) BEGIN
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
            'c969fb8d-c4dd-46e0-abaa-a1c8571b423f',
            '02E26617-130C-4A5A-B4D2-76F06F01C6A1', -- Entity: MJ: Field Suggestions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '02E26617-130C-4A5A-B4D2-76F06F01C6A1'),
            'LinkedRecordUUID',
            'Linked Record UUID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df95a0b4-db60-4ebd-8d08-aaa6f7b238cc' OR (EntityID = 'B46E1990-487D-45D6-B91E-A77D58ED0229' AND Name = 'LinkedRecordUUID')) BEGIN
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
            'df95a0b4-db60-4ebd-8d08-aaa6f7b238cc',
            'B46E1990-487D-45D6-B91E-A77D58ED0229', -- Entity: MJ: Comments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B46E1990-487D-45D6-B91E-A77D58ED0229'),
            'LinkedRecordUUID',
            'Linked Record UUID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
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

/* SQL text to sync entity indexes (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '875aa994-ae98-499c-a261-6b3045b4a279', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_Conversation_LinkedRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Conversation_LinkedRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e26935de-cc27-4d0f-9076-a68cc3abe815', ei.[ID], '824E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Conversation_LinkedRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9f43aa5c-ee3b-46a5-b4ab-86d605b18027', '2B248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_RecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_RecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd02e12b9-aae0-4faa-a6bf-a572cb5b4e73', ei.[ID], '204417F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_FileEntityRecordLink_RecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6ed4f2c3-c60a-4591-b390-97729c0970d0', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'IDX_AUTO_MJ_FKEY_RecordArtifact_RecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordArtifact_RecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9b69ffc7-6cc0-40a6-a024-3302ff3ed7b4', ei.[ID], 'B0DCD9A7-EFF1-4C63-8E0C-7EDE33AA8CEB', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordArtifact_RecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '109202c4-e5e7-43ad-b01f-df65ec94218d', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', 'IDX_AUTO_MJ_FKEY_Artifact_DelegateRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Artifact_DelegateRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '454f1bbe-9f4f-4da5-96d1-f7ca033709b7', ei.[ID], 'F6A80ADC-8465-40D5-A2C6-8E654C28B9DF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Artifact_DelegateRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

