-- =============================================================================
-- Slice 2: Core Projections, Hierarchy Closures & Initial Backfill
-- =============================================================================
-- Plan: plans/mj-core-record-access-framework.md (Section 6.1 / Section 7 Slice 2)
--
-- Scope:
--   1. Least-privilege SELECT grants for [mj_rls_trigger_exec] on the 7 Core ACL
--      and hierarchy source tables read inside triggers.
--   2. Canonical key normalization helper scalar expressions inline across triggers
--      (raw UUID / 'ID|<uuid>' -> RecordUUID + lowercase key; composite <= 350 ->
--      lowercase key; > 350 -> 'sha256:' + UTF-8 SHA-256 hex).
--   3. Dual-trigger / projection triggers (compiled with ANSI_NULLS + QUOTED_IDENTIFIER
--      for filtered provenance unique indexes and executing AS [mj_rls_trigger_exec]):
--        - __mj.AccessControlRule    -> RecordAccessGrant (SourceKind='AccessControlRule')
--        - __mj.ResourcePermission   -> RecordAccessGrant (SourceKind='ResourcePermission')
--        - __mj.ResourceType         -> cascade refresh for EntityID changes
--        - __mj.ArtifactPermission   -> RecordAccessGrant (SourceKind='ArtifactPermission')
--        - __mj.CollectionPermission -> RecordAccessGrant (SourceKind='CollectionPermission')
--        - __mj.Collection (OwnerID) -> RecordAccessGrant (SourceKind='Owner')
--        - __mj.Employee (SupervisorID) -> RecordHierarchyClosure (InheritanceScope='Reporting')
--        - __mj.Collection (ParentID)   -> RecordHierarchyClosure (InheritanceScope='Containment')
--   4. Idempotent initial backfill for both Core hierarchy closures and all 5
--      Core grant sources + atomic Entity flip on MJ: Collections:
--        HasContainmentClosure = 1, RecordAccessModel = N'RecordGrant'.
-- =============================================================================

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- -----------------------------------------------------------------------------
-- 1. Least-privilege SELECT grants for [mj_rls_trigger_exec] on source tables
-- -----------------------------------------------------------------------------
GRANT SELECT ON [${flyway:defaultSchema}].[AccessControlRule] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[ResourcePermission] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[ResourceType] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[ArtifactPermission] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[CollectionPermission] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Collection] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Employee] TO [mj_rls_trigger_exec];
GO

-- -----------------------------------------------------------------------------
-- 1b. Stateless UTF-8 SHA-256 helper matching PostgreSQL & TS canonical keys
--     Note: T-SQL variables cannot carry COLLATE directly, so inserting into a
--     single-row table variable with Latin1_General_100_BIN2_UTF8 encodes
--     arbitrary NVARCHAR (Latin-1, CJK, surrogate emoji) losslessly to UTF-8.
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256]
(
    @Input NVARCHAR(MAX)
)
RETURNS NVARCHAR(64)
AS
BEGIN
    IF @Input IS NULL
        RETURN NULL;

    DECLARE @Utf8 TABLE (
        V VARCHAR(MAX) COLLATE Latin1_General_100_BIN2_UTF8 NOT NULL
    );
    INSERT INTO @Utf8 (V) VALUES (@Input);

    RETURN (
        SELECT TOP 1 LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', V), 2))
        FROM @Utf8
    );
END;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256] TO PUBLIC;
GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256] TO [mj_rls_trigger_exec];
GO

CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length]
(
    @Input NVARCHAR(MAX)
)
RETURNS INT
AS
BEGIN
    IF @Input IS NULL
        RETURN NULL;

    DECLARE @Utf8 TABLE (
        V VARCHAR(MAX) COLLATE Latin1_General_100_BIN2_UTF8 NOT NULL
    );
    INSERT INTO @Utf8 (V) VALUES (@Input);

    RETURN (
        SELECT TOP 1 DATALENGTH(V)
        FROM @Utf8
    );
END;
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length] TO PUBLIC;
GRANT EXECUTE ON [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length] TO [mj_rls_trigger_exec];
GO

-- -----------------------------------------------------------------------------
-- 2. Trigger: __mj.AccessControlRule -> __mj.RecordAccessGrant
--    Excludes CanCreate-only rules intentionally (app-enforced pre-insert).
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAccessControlRule_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[AccessControlRule]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @AffectedKeys (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
    FROM (
        SELECT [ID] FROM deleted
        UNION ALL
        SELECT [ID] FROM inserted
    ) AS src;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'
      AND rag.[SourceKind] = N'AccessControlRule';

    IF EXISTS (SELECT 1 FROM inserted)
    BEGIN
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
            i.[GranteeType],
            CASE WHEN i.[GranteeType] IN (N'Everyone', N'Public') THEN NULL ELSE i.[GranteeID] END,
            i.[CanRead],
            i.[CanUpdate],
            i.[CanDelete],
            i.[CanShare],
            CASE
                WHEN i.[GranteeType] IN (N'Everyone', N'Public') THEN 3
                WHEN i.[GranteeType] = N'Role' THEN 1
                ELSE 0
            END,
            0,
            1,
            N'AccessControlRule',
            'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826',
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            i.[ExpiresAt]
        FROM inserted AS i
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.[RecordID]) AS TrimmedKey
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
        WHERE (i.[CanRead] = 1 OR i.[CanUpdate] = 1 OR i.[CanDelete] = 1 OR i.[CanShare] = 1)
          AND i.[RecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND (i.[GranteeType] IN (N'Everyone', N'Public') OR i.[GranteeID] IS NOT NULL);
    END;
END;
GO

-- -----------------------------------------------------------------------------
-- 3. Trigger: __mj.ResourcePermission & __mj.ResourceType -> __mj.RecordAccessGrant
--    Projects Approved permissions where StartSharingAt is null or <= GETUTCDATE().
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgResourcePermission_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[ResourcePermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @AffectedKeys (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
    FROM (
        SELECT [ID] FROM deleted
        UNION ALL
        SELECT [ID] FROM inserted
    ) AS src;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE'
      AND rag.[SourceKind] = N'ResourcePermission';

    IF EXISTS (SELECT 1 FROM inserted)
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
            CASE
                WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
                WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
                ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
            END,
            i.[Type],
            CASE WHEN i.[Type] = N'User' THEN i.[UserID] ELSE i.[RoleID] END,
            1,
            CASE WHEN i.[PermissionLevel] IN (N'Edit', N'Owner') THEN 1 ELSE 0 END,
            CASE WHEN i.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
            CASE WHEN i.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
            CASE WHEN i.[Type] = N'User' THEN 0 ELSE 1 END,
            0,
            1,
            N'ResourcePermission',
            '201852E1-4587-EF11-8473-6045BDF077EE',
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            i.[EndSharingAt]
        FROM inserted AS i
        INNER JOIN [${flyway:defaultSchema}].[ResourceType] AS rt
            ON rt.[ID] = i.[ResourceTypeID]
        CROSS APPLY (
            SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM i.[ResourceRecordID]) AS TrimmedKey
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
        WHERE i.[Status] = N'Approved'
          AND rt.[EntityID] IS NOT NULL
          AND i.[PermissionLevel] IN (N'View', N'Edit', N'Owner')
          AND i.[ResourceRecordID] IS NOT NULL
          AND DATALENGTH(tk.TrimmedKey) > 0
          AND ((i.[Type] = N'User' AND i.[UserID] IS NOT NULL) OR (i.[Type] = N'Role' AND i.[RoleID] IS NOT NULL))
          AND (i.[StartSharingAt] IS NULL OR i.[StartSharingAt] <= @NowUtc);
    END;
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
        CASE WHEN rp.[PermissionLevel] IN (N'Edit', N'Owner') THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
        CASE WHEN rp.[PermissionLevel] = N'Owner' THEN 1 ELSE 0 END,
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
      AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @NowUtc);
END;
GO

-- -----------------------------------------------------------------------------
-- 4. Trigger: __mj.ArtifactPermission -> __mj.RecordAccessGrant
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgArtifactPermission_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[ArtifactPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @AffectedKeys (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
    FROM (
        SELECT [ID] FROM deleted
        UNION ALL
        SELECT [ID] FROM inserted
    ) AS src;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'
      AND rag.[SourceKind] = N'ArtifactPermission';

    IF EXISTS (SELECT 1 FROM inserted)
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
            i.[ArtifactID],
            LOWER(CONVERT(NVARCHAR(36), i.[ArtifactID])),
            N'User',
            i.[UserID],
            i.[CanRead],
            i.[CanEdit],
            i.[CanDelete],
            i.[CanShare],
            0,
            0,
            1,
            N'ArtifactPermission',
            '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            NULL
        FROM inserted AS i
        WHERE (i.[CanRead] = 1 OR i.[CanEdit] = 1 OR i.[CanDelete] = 1 OR i.[CanShare] = 1);
    END;
END;
GO

-- -----------------------------------------------------------------------------
-- 5. Trigger: __mj.CollectionPermission -> __mj.RecordAccessGrant
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollectionPermission_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[CollectionPermission]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @AffectedKeys (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
    FROM (
        SELECT [ID] FROM deleted
        UNION ALL
        SELECT [ID] FROM inserted
    ) AS src;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'
      AND rag.[SourceKind] = N'CollectionPermission';

    IF EXISTS (SELECT 1 FROM inserted)
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
            i.[CollectionID],
            LOWER(CONVERT(NVARCHAR(36), i.[CollectionID])),
            N'User',
            i.[UserID],
            i.[CanRead],
            i.[CanEdit],
            i.[CanDelete],
            i.[CanShare],
            0,
            0,
            1,
            N'CollectionPermission',
            '55E5A944-6ECD-491D-A4E9-99E1453FEBDB',
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            NULL
        FROM inserted AS i
        WHERE (i.[CanRead] = 1 OR i.[CanEdit] = 1 OR i.[CanDelete] = 1 OR i.[CanShare] = 1);
    END;
END;
GO

-- -----------------------------------------------------------------------------
-- 6. Trigger: __mj.Collection (OwnerID) -> __mj.RecordAccessGrant (SourceKind='Owner')
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollection_ProjectRecordAccessGrant]
ON [${flyway:defaultSchema}].[Collection]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    IF EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted)
    BEGIN
        IF NOT UPDATE([OwnerID])
            RETURN;

        IF NOT EXISTS (
            SELECT 1
            FROM inserted AS i
            INNER JOIN deleted AS d ON i.[ID] = d.[ID]
            WHERE i.[OwnerID] <> d.[OwnerID]
               OR (i.[OwnerID] IS NULL AND d.[OwnerID] IS NOT NULL)
               OR (i.[OwnerID] IS NOT NULL AND d.[OwnerID] IS NULL)
        )
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    INSERT INTO @AffectedKeys (SourceKey)
    SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
    FROM (
        SELECT [ID] FROM deleted
        UNION ALL
        SELECT [ID] FROM inserted
    ) AS src;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
      AND rag.[SourceKind] = N'Owner';

    IF EXISTS (SELECT 1 FROM inserted)
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
            i.[ID],
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            N'User',
            i.[OwnerID],
            1,
            1,
            1,
            1,
            0,
            0,
            1,
            N'Owner',
            'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
            LOWER(CONVERT(NVARCHAR(36), i.[ID])),
            NULL
        FROM inserted AS i
        WHERE i.[OwnerID] IS NOT NULL;
    END;
END;
GO

-- -----------------------------------------------------------------------------
-- 7. Trigger: __mj.Employee (SupervisorID) -> __mj.RecordHierarchyClosure [Reporting]
--    Incremental closure maintenance under sp_getapplock (deadlock-free: reads/
--    writes RecordHierarchyClosure + inserted/deleted only, never scans Employee).
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgEmployee_MaintainHierarchyClosure]
ON [${flyway:defaultSchema}].[Employee]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @IsUpdate BIT = CASE WHEN EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted) THEN 1 ELSE 0 END;

    IF @IsUpdate = 1
    BEGIN
        IF NOT UPDATE([SupervisorID])
            RETURN;

        IF NOT EXISTS (
            SELECT 1
            FROM inserted AS i
            INNER JOIN deleted AS d ON i.[ID] = d.[ID]
            WHERE i.[SupervisorID] <> d.[SupervisorID]
               OR (i.[SupervisorID] IS NULL AND d.[SupervisorID] IS NOT NULL)
               OR (i.[SupervisorID] IS NOT NULL AND d.[SupervisorID] IS NULL)
        )
            RETURN;
    END;

    DECLARE @LockRes INT;
    EXEC @LockRes = sp_getapplock
        @Resource = N'MJ_RHC:D5238F34-2837-EF11-86D4-6045BDEE16E6:Reporting',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 30000;
    IF @LockRes < 0
        THROW 50002, N'Failed to acquire hierarchy closure lock for MJ: Employees (SupervisorID).', 1;

    DECLARE @DeletedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    DECLARE @InsertedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);
    DECLARE @MovedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);
    DECLARE @Reattach TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);

    INSERT INTO @DeletedIds (ID)
    SELECT d.[ID]
    FROM deleted AS d
    WHERE NOT EXISTS (SELECT 1 FROM inserted AS i WHERE i.[ID] = d.[ID]);

    INSERT INTO @InsertedIds (ID, NewParentID)
    SELECT i.[ID], i.[SupervisorID]
    FROM inserted AS i
    WHERE NOT EXISTS (SELECT 1 FROM deleted AS d WHERE d.[ID] = i.[ID]);

    INSERT INTO @MovedIds (ID, NewParentID)
    SELECT i.[ID], i.[SupervisorID]
    FROM inserted AS i
    INNER JOIN deleted AS d ON i.[ID] = d.[ID]
    WHERE i.[SupervisorID] <> d.[SupervisorID]
       OR (i.[SupervisorID] IS NULL AND d.[SupervisorID] IS NOT NULL)
       OR (i.[SupervisorID] IS NOT NULL AND d.[SupervisorID] IS NULL);

    INSERT INTO @Reattach (ChildID, NewParentID)
    SELECT [ID], [NewParentID] FROM @InsertedIds WHERE [NewParentID] IS NOT NULL
    UNION ALL
    SELECT [ID], [NewParentID] FROM @MovedIds WHERE [NewParentID] IS NOT NULL;

    IF EXISTS (SELECT 1 FROM @Reattach WHERE ChildID = NewParentID)
        THROW 50001, N'Hierarchy cycle detected in MJ: Employees (SupervisorID): a record cannot be its own ancestor.', 1;

    IF EXISTS (SELECT 1 FROM @DeletedIds)
    BEGIN
        DELETE rhc
        FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
        WHERE rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
          AND rhc.[InheritanceScope] = N'Reporting'
          AND (
              EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[AncestorUUID])
              OR EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[DescendantUUID])
          );
    END;

    IF EXISTS (SELECT 1 FROM @MovedIds)
    BEGIN
        DELETE rhc
        FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
        WHERE rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
          AND rhc.[InheritanceScope] = N'Reporting'
          AND rhc.[Depth] > 0
          AND EXISTS (
              SELECT 1
              FROM @MovedIds AS m
              INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS up
                  ON up.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
                 AND up.[InheritanceScope] = N'Reporting'
                 AND up.[DescendantUUID] = m.ID
                 AND up.[AncestorUUID] = rhc.[AncestorUUID]
                 AND up.[Depth] > 0
              INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dn
                  ON dn.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
                 AND dn.[InheritanceScope] = N'Reporting'
                 AND dn.[AncestorUUID] = m.ID
                 AND dn.[DescendantUUID] = rhc.[DescendantUUID]
          );
    END;

    IF EXISTS (SELECT 1 FROM @InsertedIds)
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'D5238F34-2837-EF11-86D4-6045BDEE16E6',
            ins.ID,
            ins.ID,
            LOWER(CONVERT(NVARCHAR(36), ins.ID)),
            LOWER(CONVERT(NVARCHAR(36), ins.ID)),
            0,
            N'Reporting'
        FROM @InsertedIds AS ins
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
              AND ex.[InheritanceScope] = N'Reporting'
              AND ex.[AncestorKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
              AND ex.[DescendantKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
        );
    END;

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
            THROW 50001, N'Hierarchy cycle detected in MJ: Employees (SupervisorID): cyclic parent chain.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
                ON ex.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
               AND ex.[InheritanceScope] = N'Reporting'
               AND ex.[AncestorUUID] = w.ChildID
               AND ex.[DescendantUUID] = w.NewParentID
        )
            THROW 50001, N'Hierarchy cycle detected in MJ: Employees (SupervisorID): target parent is within subtree.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
                ON anc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
               AND anc.[InheritanceScope] = N'Reporting'
               AND anc.[DescendantUUID] = w.NewParentID
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
                ON dsc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
               AND dsc.[InheritanceScope] = N'Reporting'
               AND dsc.[AncestorUUID] = w.ChildID
            WHERE anc.[Depth] + 1 + dsc.[Depth] > 32
        )
            THROW 50001, N'Hierarchy maximum depth (32) exceeded in MJ: Employees (SupervisorID).', 1;

        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'D5238F34-2837-EF11-86D4-6045BDEE16E6',
            anc.[AncestorUUID],
            dsc.[DescendantUUID],
            anc.[AncestorKey],
            dsc.[DescendantKey],
            MIN(anc.[Depth] + 1 + dsc.[Depth]),
            N'Reporting'
        FROM @Wave AS w
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
            ON anc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND anc.[InheritanceScope] = N'Reporting'
           AND anc.[DescendantUUID] = w.NewParentID
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
            ON dsc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND dsc.[InheritanceScope] = N'Reporting'
           AND dsc.[AncestorUUID] = w.ChildID
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
              AND ex.[InheritanceScope] = N'Reporting'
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

-- -----------------------------------------------------------------------------
-- 8. Trigger: __mj.Collection (ParentID) -> __mj.RecordHierarchyClosure [Containment]
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgCollection_MaintainHierarchyClosure]
ON [${flyway:defaultSchema}].[Collection]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @IsUpdate BIT = CASE WHEN EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted) THEN 1 ELSE 0 END;

    IF @IsUpdate = 1
    BEGIN
        IF NOT UPDATE([ParentID])
            RETURN;

        IF NOT EXISTS (
            SELECT 1
            FROM inserted AS i
            INNER JOIN deleted AS d ON i.[ID] = d.[ID]
            WHERE i.[ParentID] <> d.[ParentID]
               OR (i.[ParentID] IS NULL AND d.[ParentID] IS NOT NULL)
               OR (i.[ParentID] IS NOT NULL AND d.[ParentID] IS NULL)
        )
            RETURN;
    END;

    DECLARE @LockRes INT;
    EXEC @LockRes = sp_getapplock
        @Resource = N'MJ_RHC:FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E:Containment',
        @LockMode = 'Exclusive',
        @LockOwner = 'Transaction',
        @LockTimeout = 30000;
    IF @LockRes < 0
        THROW 50002, N'Failed to acquire hierarchy closure lock for MJ: Collections (ParentID).', 1;

    DECLARE @DeletedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    DECLARE @InsertedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);
    DECLARE @MovedIds TABLE (ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NULL);
    DECLARE @Reattach TABLE (ChildID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY, NewParentID UNIQUEIDENTIFIER NOT NULL);

    INSERT INTO @DeletedIds (ID)
    SELECT d.[ID]
    FROM deleted AS d
    WHERE NOT EXISTS (SELECT 1 FROM inserted AS i WHERE i.[ID] = d.[ID]);

    INSERT INTO @InsertedIds (ID, NewParentID)
    SELECT i.[ID], i.[ParentID]
    FROM inserted AS i
    WHERE NOT EXISTS (SELECT 1 FROM deleted AS d WHERE d.[ID] = i.[ID]);

    INSERT INTO @MovedIds (ID, NewParentID)
    SELECT i.[ID], i.[ParentID]
    FROM inserted AS i
    INNER JOIN deleted AS d ON i.[ID] = d.[ID]
    WHERE i.[ParentID] <> d.[ParentID]
       OR (i.[ParentID] IS NULL AND d.[ParentID] IS NOT NULL)
       OR (i.[ParentID] IS NOT NULL AND d.[ParentID] IS NULL);

    INSERT INTO @Reattach (ChildID, NewParentID)
    SELECT [ID], [NewParentID] FROM @InsertedIds WHERE [NewParentID] IS NOT NULL
    UNION ALL
    SELECT [ID], [NewParentID] FROM @MovedIds WHERE [NewParentID] IS NOT NULL;

    IF EXISTS (SELECT 1 FROM @Reattach WHERE ChildID = NewParentID)
        THROW 50001, N'Hierarchy cycle detected in MJ: Collections (ParentID): a record cannot be its own ancestor.', 1;

    IF EXISTS (SELECT 1 FROM @DeletedIds)
    BEGIN
        DELETE rhc
        FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
        WHERE rhc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
          AND rhc.[InheritanceScope] = N'Containment'
          AND (
              EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[AncestorUUID])
              OR EXISTS (SELECT 1 FROM @DeletedIds AS del WHERE del.ID = rhc.[DescendantUUID])
          );
    END;

    IF EXISTS (SELECT 1 FROM @MovedIds)
    BEGIN
        DELETE rhc
        FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
        WHERE rhc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
          AND rhc.[InheritanceScope] = N'Containment'
          AND rhc.[Depth] > 0
          AND EXISTS (
              SELECT 1
              FROM @MovedIds AS m
              INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS up
                  ON up.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
                 AND up.[InheritanceScope] = N'Containment'
                 AND up.[DescendantUUID] = m.ID
                 AND up.[AncestorUUID] = rhc.[AncestorUUID]
                 AND up.[Depth] > 0
              INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dn
                  ON dn.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
                 AND dn.[InheritanceScope] = N'Containment'
                 AND dn.[AncestorUUID] = m.ID
                 AND dn.[DescendantUUID] = rhc.[DescendantUUID]
          );
    END;

    IF EXISTS (SELECT 1 FROM @InsertedIds)
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
            ins.ID,
            ins.ID,
            LOWER(CONVERT(NVARCHAR(36), ins.ID)),
            LOWER(CONVERT(NVARCHAR(36), ins.ID)),
            0,
            N'Containment'
        FROM @InsertedIds AS ins
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
              AND ex.[InheritanceScope] = N'Containment'
              AND ex.[AncestorKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
              AND ex.[DescendantKey] = LOWER(CONVERT(NVARCHAR(36), ins.ID))
        );
    END;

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
            THROW 50001, N'Hierarchy cycle detected in MJ: Collections (ParentID): cyclic parent chain.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
                ON ex.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
               AND ex.[InheritanceScope] = N'Containment'
               AND ex.[AncestorUUID] = w.ChildID
               AND ex.[DescendantUUID] = w.NewParentID
        )
            THROW 50001, N'Hierarchy cycle detected in MJ: Collections (ParentID): target parent is within subtree.', 1;

        IF EXISTS (
            SELECT 1
            FROM @Wave AS w
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
                ON anc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
               AND anc.[InheritanceScope] = N'Containment'
               AND anc.[DescendantUUID] = w.NewParentID
            INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
                ON dsc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
               AND dsc.[InheritanceScope] = N'Containment'
               AND dsc.[AncestorUUID] = w.ChildID
            WHERE anc.[Depth] + 1 + dsc.[Depth] > 32
        )
            THROW 50001, N'Hierarchy maximum depth (32) exceeded in MJ: Collections (ParentID).', 1;

        INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
            ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
        SELECT
            'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
            anc.[AncestorUUID],
            dsc.[DescendantUUID],
            anc.[AncestorKey],
            dsc.[DescendantKey],
            MIN(anc.[Depth] + 1 + dsc.[Depth]),
            N'Containment'
        FROM @Wave AS w
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS anc
            ON anc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
           AND anc.[InheritanceScope] = N'Containment'
           AND anc.[DescendantUUID] = w.NewParentID
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS dsc
            ON dsc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
           AND dsc.[InheritanceScope] = N'Containment'
           AND dsc.[AncestorUUID] = w.ChildID
        WHERE NOT EXISTS (
            SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS ex
            WHERE ex.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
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

-- -----------------------------------------------------------------------------
-- 9. Idempotent Initial Backfill (Closures + 5 Core Grant Sources) & Model Flip
-- -----------------------------------------------------------------------------
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- 9a. Reconcile MJ: Employees [Reporting] closure
DECLARE @EmpWalk TABLE (
    AncestorUUID   UNIQUEIDENTIFIER NOT NULL,
    DescendantUUID UNIQUEIDENTIFIER NOT NULL,
    Depth          INT NOT NULL,
    IsCycle        BIT NOT NULL
);

;WITH EmpWalk AS (
    SELECT
        e.[ID] AS AncestorUUID,
        e.[ID] AS DescendantUUID,
        0 AS Depth,
        CASE WHEN e.[SupervisorID] = e.[ID] THEN 1 ELSE 0 END AS IsCycle
    FROM [${flyway:defaultSchema}].[Employee] AS e
    UNION ALL
    SELECT
        w.AncestorUUID,
        c.[ID] AS DescendantUUID,
        w.Depth + 1,
        CASE WHEN c.[ID] = w.AncestorUUID THEN 1 ELSE 0 END AS IsCycle
    FROM EmpWalk AS w
    INNER JOIN [${flyway:defaultSchema}].[Employee] AS c
        ON c.[SupervisorID] = w.DescendantUUID
    WHERE w.Depth < 33 AND w.IsCycle = 0
)
INSERT INTO @EmpWalk (AncestorUUID, DescendantUUID, Depth, IsCycle)
SELECT AncestorUUID, DescendantUUID, Depth, IsCycle
FROM EmpWalk
OPTION (MAXRECURSION 100);

IF EXISTS (SELECT 1 FROM @EmpWalk WHERE IsCycle = 1 OR Depth > 32)
    THROW 50001, N'Hierarchy integrity violation in MJ: Employees (SupervisorID) backfill: cycle or depth > 32 detected.', 1;

DELETE rhc
FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
WHERE rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
  AND rhc.[InheritanceScope] = N'Reporting';

INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
    ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
SELECT
    'D5238F34-2837-EF11-86D4-6045BDEE16E6',
    w.AncestorUUID,
    w.DescendantUUID,
    LOWER(CONVERT(NVARCHAR(36), w.AncestorUUID)),
    LOWER(CONVERT(NVARCHAR(36), w.DescendantUUID)),
    w.Depth,
    N'Reporting'
FROM @EmpWalk AS w
WHERE w.IsCycle = 0 AND w.Depth <= 32;

-- 9b. Reconcile MJ: Collections [Containment] closure
DECLARE @CollWalk TABLE (
    AncestorUUID   UNIQUEIDENTIFIER NOT NULL,
    DescendantUUID UNIQUEIDENTIFIER NOT NULL,
    Depth          INT NOT NULL,
    IsCycle        BIT NOT NULL
);

;WITH CollWalk AS (
    SELECT
        c.[ID] AS AncestorUUID,
        c.[ID] AS DescendantUUID,
        0 AS Depth,
        CASE WHEN c.[ParentID] = c.[ID] THEN 1 ELSE 0 END AS IsCycle
    FROM [${flyway:defaultSchema}].[Collection] AS c
    UNION ALL
    SELECT
        w.AncestorUUID,
        ch.[ID] AS DescendantUUID,
        w.Depth + 1,
        CASE WHEN ch.[ID] = w.AncestorUUID THEN 1 ELSE 0 END AS IsCycle
    FROM CollWalk AS w
    INNER JOIN [${flyway:defaultSchema}].[Collection] AS ch
        ON ch.[ParentID] = w.DescendantUUID
    WHERE w.Depth < 33 AND w.IsCycle = 0
)
INSERT INTO @CollWalk (AncestorUUID, DescendantUUID, Depth, IsCycle)
SELECT AncestorUUID, DescendantUUID, Depth, IsCycle
FROM CollWalk
OPTION (MAXRECURSION 100);

IF EXISTS (SELECT 1 FROM @CollWalk WHERE IsCycle = 1 OR Depth > 32)
    THROW 50001, N'Hierarchy integrity violation in MJ: Collections (ParentID) backfill: cycle or depth > 32 detected.', 1;

DELETE rhc
FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
WHERE rhc.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'
  AND rhc.[InheritanceScope] = N'Containment';

INSERT INTO [${flyway:defaultSchema}].[RecordHierarchyClosure]
    ([EntityID], [AncestorUUID], [DescendantUUID], [AncestorKey], [DescendantKey], [Depth], [InheritanceScope])
SELECT
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
    w.AncestorUUID,
    w.DescendantUUID,
    LOWER(CONVERT(NVARCHAR(36), w.AncestorUUID)),
    LOWER(CONVERT(NVARCHAR(36), w.DescendantUUID)),
    w.Depth,
    N'Containment'
FROM @CollWalk AS w
WHERE w.IsCycle = 0 AND w.Depth <= 32;

-- 9c. Clean stale Core-source grants & re-project all 5 Core grant sources
DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE ([SourceEntityID] = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826' AND [SourceKind] = N'AccessControlRule')
   OR ([SourceEntityID] = '201852E1-4587-EF11-8473-6045BDF077EE' AND [SourceKind] = N'ResourcePermission')
   OR ([SourceEntityID] = '19846E1A-FD8E-405F-A0FA-42A7AA44758D' AND [SourceKind] = N'ArtifactPermission')
   OR ([SourceEntityID] = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB' AND [SourceKind] = N'CollectionPermission')
   OR ([SourceEntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E' AND [SourceKind] = N'Owner');

-- Source 1: AccessControlRule
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    acr.[EntityID],
    parsed.RecUuid,
    CASE
        WHEN parsed.RecUuid IS NOT NULL THEN LOWER(CONVERT(NVARCHAR(36), parsed.RecUuid))
        WHEN [${flyway:defaultSchema}].[fn_mj_rls_utf8_byte_length](parsed.NormKey) <= 350 THEN parsed.NormKey
        ELSE N'sha256:' + [${flyway:defaultSchema}].[fn_mj_rls_utf8_sha256](parsed.NormKey)
    END,
    acr.[GranteeType],
    CASE WHEN acr.[GranteeType] IN (N'Everyone', N'Public') THEN NULL ELSE acr.[GranteeID] END,
    acr.[CanRead],
    acr.[CanUpdate],
    acr.[CanDelete],
    acr.[CanShare],
    CASE
        WHEN acr.[GranteeType] IN (N'Everyone', N'Public') THEN 3
        WHEN acr.[GranteeType] = N'Role' THEN 1
        ELSE 0
    END,
    0,
    1,
    N'AccessControlRule',
    'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826',
    LOWER(CONVERT(NVARCHAR(36), acr.[ID])),
    acr.[ExpiresAt]
FROM [${flyway:defaultSchema}].[AccessControlRule] AS acr
CROSS APPLY (
    SELECT TRIM(N' ' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM acr.[RecordID]) AS TrimmedKey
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
WHERE (acr.[CanRead] = 1 OR acr.[CanUpdate] = 1 OR acr.[CanDelete] = 1 OR acr.[CanShare] = 1)
  AND acr.[RecordID] IS NOT NULL
  AND DATALENGTH(tk.TrimmedKey) > 0
  AND (acr.[GranteeType] IN (N'Everyone', N'Public') OR acr.[GranteeID] IS NOT NULL);

-- Source 2: ResourcePermission
DECLARE @BackfillNowUtc DATETIMEOFFSET(7) = GETUTCDATE();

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
  AND (rp.[StartSharingAt] IS NULL OR rp.[StartSharingAt] <= @BackfillNowUtc);

-- Source 3: ArtifactPermission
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
    ap.[CanRead],
    ap.[CanEdit],
    ap.[CanDelete],
    ap.[CanShare],
    0,
    0,
    1,
    N'ArtifactPermission',
    '19846E1A-FD8E-405F-A0FA-42A7AA44758D',
    LOWER(CONVERT(NVARCHAR(36), ap.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[ArtifactPermission] AS ap
WHERE (ap.[CanRead] = 1 OR ap.[CanEdit] = 1 OR ap.[CanDelete] = 1 OR ap.[CanShare] = 1);

-- Source 4: CollectionPermission
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
    cp.[CollectionID],
    LOWER(CONVERT(NVARCHAR(36), cp.[CollectionID])),
    N'User',
    cp.[UserID],
    cp.[CanRead],
    cp.[CanEdit],
    cp.[CanDelete],
    cp.[CanShare],
    0,
    0,
    1,
    N'CollectionPermission',
    '55E5A944-6ECD-491D-A4E9-99E1453FEBDB',
    LOWER(CONVERT(NVARCHAR(36), cp.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[CollectionPermission] AS cp
WHERE (cp.[CanRead] = 1 OR cp.[CanEdit] = 1 OR cp.[CanDelete] = 1 OR cp.[CanShare] = 1);

-- Source 5: Collection OwnerID
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
    c.[ID],
    LOWER(CONVERT(NVARCHAR(36), c.[ID])),
    N'User',
    c.[OwnerID],
    1,
    1,
    1,
    1,
    0,
    0,
    1,
    N'Owner',
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E',
    LOWER(CONVERT(NVARCHAR(36), c.[ID])),
    NULL
FROM [${flyway:defaultSchema}].[Collection] AS c
WHERE c.[OwnerID] IS NOT NULL;

-- 9d. Atomic flip for MJ: Collections once Containment closure + Owner/Permission grants are backfilled
UPDATE [${flyway:defaultSchema}].[Entity]
   SET [HasContainmentClosure] = 1,
       [RecordAccessModel] = N'RecordGrant'
 WHERE [ID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E';
GO
