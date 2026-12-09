-- =============================================================================
-- RLS & Record Access Performance Architecture (Pillars 1, 2, 4)
-- =============================================================================
-- Scope:
--   1. Materialize [${flyway:defaultSchema}].[UserEffectivePrincipal] (internal RLS projection table)
--      replacing the 8-branch vwUserEffectivePrincipals / MSTVF evaluation on
--      every RLS predicate with a clustered PK seek on (UserID, PrincipalType,
--      PrincipalID, MaxVisibilityTier, ViaHierarchy) + runtime ExpiresAt guard.
--      Synchronously maintained via WITH EXECUTE AS N'mj_rls_trigger_exec'
--      triggers on User, UserRole, Employee, PrincipalGroupMember, and
--      RecordHierarchyClosure. Repoints fn_mj_rls_user_effective_principals to
--      UserEffectivePrincipal for backwards compatibility.
--   2. Graduate 15 simple owner/broadcast Core entities from LegacyRowFilter to
--      RecordGrant via compiled EntityAccessPolicy triggers + idempotent
--      RecordAccessGrant backfill + Entity.RecordAccessModel updates.
--   3. Add Pillar 4 filtered covering indexes on AIAgentRunStep,
--      FileEntityRecordLink, and Conversation.
--   4. Upgrade hot-path spCreateAIPromptRun, spCreateConversationDetail, and
--      spCreateConversation to materialize @__mj_InsertedID as a scalar before
--      the return SELECT (eliminating the @InsertedRow table-variable subquery
--      plan penalty while preserving full RLS enforcement).
-- =============================================================================

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

-- -----------------------------------------------------------------------------
-- 1. Materialized UserEffectivePrincipal Table, Grants, Refresh SP, Triggers
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[UserEffectivePrincipal] (
    [UserID]            UNIQUEIDENTIFIER NOT NULL,
    [PrincipalType]     NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalID]       UNIQUEIDENTIFIER NOT NULL,
    [MaxVisibilityTier] TINYINT NOT NULL,
    [ViaHierarchy]      BIT NOT NULL,
    [ExpiresAt]         DATETIMEOFFSET(7) NULL,
    CONSTRAINT [PK_UserEffectivePrincipal] PRIMARY KEY CLUSTERED (
        [UserID], [PrincipalType], [PrincipalID], [MaxVisibilityTier], [ViaHierarchy]
    )
);
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Internal materialized RLS projection of effective security principals per user (8-branch equivalent of vwUserEffectivePrincipals), synchronously maintained by triggers on User, UserRole, Employee, PrincipalGroupMember, and RecordHierarchyClosure.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserEffectivePrincipal';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'User ID holding this effective principal.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'UserID';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Principal category (User, Role, Employee, Company, Group, Person, etc.).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'PrincipalType';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'UUID of the effective principal.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'PrincipalID';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Maximum visibility tier (0..3) permitted via this principal.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'MaxVisibilityTier';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'1 when derived transitively through a hierarchy closure (Depth > 0); 0 when direct.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'ViaHierarchy';
GO
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional UTC expiration timestamp; NULL means non-expiring (permanent path wins over expiring path during coalescing).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'UserEffectivePrincipal', @level2type = N'COLUMN', @level2name = N'ExpiresAt';
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserEffectivePrincipal] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[UserEffectivePrincipal] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[User] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[UserRole] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Employee] TO [mj_rls_trigger_exec];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals]
    @AffectedUserIDsJSON NVARCHAR(MAX) = NULL,
    @FullRebuild BIT = 0
WITH EXECUTE AS N'mj_rls_trigger_exec'
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @TargetUsers TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);

    IF @FullRebuild = 0
    BEGIN
        IF @AffectedUserIDsJSON IS NULL OR LEN(@AffectedUserIDsJSON) = 0
            RETURN;

        INSERT INTO @TargetUsers ([UserID])
        SELECT DISTINCT TRY_CONVERT(UNIQUEIDENTIFIER, j.[value])
        FROM OPENJSON(@AffectedUserIDsJSON) AS j
        WHERE TRY_CONVERT(UNIQUEIDENTIFIER, j.[value]) IS NOT NULL
          AND TRY_CONVERT(UNIQUEIDENTIFIER, j.[value]) <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

        IF NOT EXISTS (SELECT 1 FROM @TargetUsers)
            RETURN;

        DELETE uep
        FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS uep
        INNER JOIN @TargetUsers AS tu ON tu.[UserID] = uep.[UserID];
    END
    ELSE
    BEGIN
        DELETE FROM [${flyway:defaultSchema}].[UserEffectivePrincipal];
    END;

    ;WITH RawPrincipals AS (
        -- 1. Direct User Identity (Tier 0, Direct)
        SELECT
            u.[ID] AS [UserID],
            CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
            u.[ID] AS [PrincipalID],
            CAST(0 AS TINYINT) AS [MaxVisibilityTier],
            CAST(0 AS BIT) AS [ViaHierarchy],
            CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[User] AS u
        WHERE u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = u.[ID]))

        UNION ALL

        -- 2. Direct Assigned Roles (Tier 1, Direct)
        SELECT
            ur.[UserID] AS [UserID],
            CAST(N'Role' AS NVARCHAR(50)) AS [PrincipalType],
            ur.[RoleID] AS [PrincipalID],
            CAST(1 AS TINYINT) AS [MaxVisibilityTier],
            CAST(0 AS BIT) AS [ViaHierarchy],
            CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[UserRole] AS ur
        WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = ur.[UserID]))

        UNION ALL

        -- 3. Employee + Reporting-Chain Subordinates
        SELECT
            u.[ID] AS [UserID],
            CAST(N'Employee' AS NVARCHAR(50)) AS [PrincipalType],
            rhc.[DescendantUUID] AS [PrincipalID],
            CAST(0 AS TINYINT) AS [MaxVisibilityTier],
            CAST(CASE WHEN rhc.[Depth] > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy],
            CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[User] AS u
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND rhc.[InheritanceScope] = N'Reporting'
           AND rhc.[AncestorUUID] = u.[EmployeeID]
        WHERE u.[EmployeeID] IS NOT NULL
          AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND rhc.[DescendantUUID] IS NOT NULL
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = u.[ID]))

        UNION ALL

        -- 4. Subordinate User Identities via Employee Reporting Chain
        SELECT
            u.[ID] AS [UserID],
            CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
            subU.[ID] AS [PrincipalID],
            CAST(0 AS TINYINT) AS [MaxVisibilityTier],
            CAST(1 AS BIT) AS [ViaHierarchy],
            CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[User] AS u
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND rhc.[InheritanceScope] = N'Reporting'
           AND rhc.[AncestorUUID] = u.[EmployeeID]
           AND rhc.[Depth] > 0
        INNER JOIN [${flyway:defaultSchema}].[User] AS subU
            ON subU.[EmployeeID] = rhc.[DescendantUUID]
        WHERE u.[EmployeeID] IS NOT NULL
          AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND subU.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = u.[ID]))

        UNION ALL

        -- 5. Active Employee Company Boundary (Tier 1, Direct)
        SELECT
            u.[ID] AS [UserID],
            CAST(N'Company' AS NVARCHAR(50)) AS [PrincipalType],
            e.[CompanyID] AS [PrincipalID],
            CAST(1 AS TINYINT) AS [MaxVisibilityTier],
            CAST(0 AS BIT) AS [ViaHierarchy],
            CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[User] AS u
        INNER JOIN [${flyway:defaultSchema}].[Employee] AS e
            ON e.[ID] = u.[EmployeeID]
        WHERE u.[EmployeeID] IS NOT NULL
          AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND e.[Active] = 1
          AND e.[CompanyID] IS NOT NULL
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = u.[ID]))

        UNION ALL

        -- 6. Unified User Group / Org / Space / Committee / Person Memberships
        SELECT
            pgm.[MemberID] AS [UserID],
            pgm.[PrincipalType] AS [PrincipalType],
            COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
            pgm.[TierLevel] AS [MaxVisibilityTier],
            CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy],
            pgm.[ExpiresAt] AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
        LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
           AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
           AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
           AND rhc.[AncestorUUID] = pgm.[PrincipalID]
        WHERE pgm.[MemberType] = N'User'
          AND pgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND pgm.[IsActive] = 1
          AND COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) IS NOT NULL
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = pgm.[MemberID]))

        UNION ALL

        -- 7. Role-Based Group / Org / Space / Queue Memberships
        SELECT
            ur.[UserID] AS [UserID],
            pgm.[PrincipalType] AS [PrincipalType],
            COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
            pgm.[TierLevel] AS [MaxVisibilityTier],
            CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy],
            pgm.[ExpiresAt] AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[UserRole] AS ur
        INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
            ON pgm.[MemberType] = N'Role'
           AND pgm.[MemberID] = ur.[RoleID]
           AND pgm.[IsActive] = 1
        LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
           AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
           AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
           AND rhc.[AncestorUUID] = pgm.[PrincipalID]
        WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) IS NOT NULL
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = ur.[UserID]))

        UNION ALL

        -- 8. Subordinate User Identities via Person Reporting Chain
        SELECT
            mgrPgm.[MemberID] AS [UserID],
            CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
            subPgm.[MemberID] AS [PrincipalID],
            CAST(0 AS TINYINT) AS [MaxVisibilityTier],
            CAST(1 AS BIT) AS [ViaHierarchy],
            CASE
                WHEN mgrPgm.[ExpiresAt] IS NULL THEN subPgm.[ExpiresAt]
                WHEN subPgm.[ExpiresAt] IS NULL THEN mgrPgm.[ExpiresAt]
                WHEN mgrPgm.[ExpiresAt] <= subPgm.[ExpiresAt] THEN mgrPgm.[ExpiresAt]
                ELSE subPgm.[ExpiresAt]
            END AS [ExpiresAt]
        FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS mgrPgm
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON mgrPgm.[PrincipalHierarchyEntityID] IS NOT NULL
           AND rhc.[EntityID] = mgrPgm.[PrincipalHierarchyEntityID]
           AND rhc.[InheritanceScope] = N'Reporting'
           AND rhc.[AncestorUUID] = mgrPgm.[PrincipalID]
           AND rhc.[Depth] > 0
        INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS subPgm
            ON subPgm.[PrincipalType] = mgrPgm.[PrincipalType]
           AND subPgm.[PrincipalID] = rhc.[DescendantUUID]
           AND subPgm.[MemberType] = N'User'
           AND subPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
           AND subPgm.[IsActive] = 1
        WHERE mgrPgm.[PrincipalType] = N'Person'
          AND mgrPgm.[MemberType] = N'User'
          AND mgrPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
          AND mgrPgm.[IsActive] = 1
          AND (@FullRebuild = 1 OR EXISTS (SELECT 1 FROM @TargetUsers AS tu WHERE tu.[UserID] = mgrPgm.[MemberID]))
    )
    INSERT INTO [${flyway:defaultSchema}].[UserEffectivePrincipal]
        ([UserID], [PrincipalType], [PrincipalID], [MaxVisibilityTier], [ViaHierarchy], [ExpiresAt])
    SELECT
        rp.[UserID],
        rp.[PrincipalType],
        rp.[PrincipalID],
        rp.[MaxVisibilityTier],
        rp.[ViaHierarchy],
        CASE
            WHEN MAX(CASE WHEN rp.[ExpiresAt] IS NULL THEN 1 ELSE 0 END) = 1 THEN NULL
            ELSE MAX(rp.[ExpiresAt])
        END AS [ExpiresAt]
    FROM RawPrincipals AS rp
    GROUP BY rp.[UserID], rp.[PrincipalType], rp.[PrincipalID], rp.[MaxVisibilityTier], rp.[ViaHierarchy];
END;
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] TO [mj_rls_trigger_exec];
GO

-- Sync Trigger 1: User -> UserEffectivePrincipal
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUser_SyncUserEffectivePrincipal]
ON [${flyway:defaultSchema}].[User]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;
    IF EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted)
       AND NOT (UPDATE([ID]) OR UPDATE([EmployeeID]))
        RETURN;

    DECLARE @Affected TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);

    INSERT INTO @Affected ([UserID])
    SELECT DISTINCT src.[UserID]
    FROM (
        SELECT [ID] AS [UserID] FROM inserted
        UNION
        SELECT [ID] AS [UserID] FROM deleted
        UNION
        SELECT mgr.[ID] AS [UserID]
        FROM (
            SELECT [EmployeeID] FROM inserted WHERE [EmployeeID] IS NOT NULL
            UNION
            SELECT [EmployeeID] FROM deleted WHERE [EmployeeID] IS NOT NULL
        ) AS emp
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND rhc.[InheritanceScope] = N'Reporting'
           AND rhc.[DescendantUUID] = emp.[EmployeeID]
           AND rhc.[Depth] > 0
        INNER JOIN [${flyway:defaultSchema}].[User] AS mgr
            ON mgr.[EmployeeID] = rhc.[AncestorUUID]
    ) AS src
    WHERE src.[UserID] IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM @Affected)
        RETURN;

    DECLARE @Json NVARCHAR(MAX) = N'[' + (
        SELECT STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO

-- Sync Trigger 2: UserRole -> UserEffectivePrincipal
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserRole_SyncUserEffectivePrincipal]
ON [${flyway:defaultSchema}].[UserRole]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @Affected TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    INSERT INTO @Affected ([UserID])
    SELECT DISTINCT [UserID]
    FROM (
        SELECT [UserID] FROM inserted
        UNION
        SELECT [UserID] FROM deleted
    ) AS src
    WHERE [UserID] IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM @Affected)
        RETURN;

    DECLARE @Json NVARCHAR(MAX) = N'[' + (
        SELECT STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO

-- Sync Trigger 3: Employee -> UserEffectivePrincipal
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgEmployee_SyncUserEffectivePrincipal]
ON [${flyway:defaultSchema}].[Employee]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;
    IF EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted)
       AND NOT (UPDATE([ID]) OR UPDATE([CompanyID]) OR UPDATE([Active]))
        RETURN;

    DECLARE @Affected TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    INSERT INTO @Affected ([UserID])
    SELECT DISTINCT u.[ID]
    FROM [${flyway:defaultSchema}].[User] AS u
    WHERE u.[EmployeeID] IN (
        SELECT [ID] FROM inserted
        UNION
        SELECT [ID] FROM deleted
    );

    IF NOT EXISTS (SELECT 1 FROM @Affected)
        RETURN;

    DECLARE @Json NVARCHAR(MAX) = N'[' + (
        SELECT STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO

-- Sync Trigger 4: PrincipalGroupMember -> UserEffectivePrincipal
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgPrincipalGroupMember_SyncUserEffectivePrincipal]
ON [${flyway:defaultSchema}].[PrincipalGroupMember]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @Changed TABLE (
        [MemberType] NVARCHAR(50) NOT NULL,
        [MemberID] UNIQUEIDENTIFIER NOT NULL,
        [PrincipalType] NVARCHAR(50) NOT NULL,
        [PrincipalID] UNIQUEIDENTIFIER NOT NULL
    );
    INSERT INTO @Changed ([MemberType], [MemberID], [PrincipalType], [PrincipalID])
    SELECT [MemberType], [MemberID], [PrincipalType], [PrincipalID] FROM inserted
    UNION
    SELECT [MemberType], [MemberID], [PrincipalType], [PrincipalID] FROM deleted;

    DECLARE @Affected TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    INSERT INTO @Affected ([UserID])
    SELECT DISTINCT src.[UserID]
    FROM (
        -- Direct User memberships (Branches 6 & 8)
        SELECT c.[MemberID] AS [UserID]
        FROM @Changed AS c
        WHERE c.[MemberType] = N'User'

        UNION

        -- Role-based memberships (Branch 7)
        SELECT ur.[UserID] AS [UserID]
        FROM @Changed AS c
        INNER JOIN [${flyway:defaultSchema}].[UserRole] AS ur
            ON c.[MemberType] = N'Role'
           AND ur.[RoleID] = c.[MemberID]

        UNION

        -- Person reporting managers when a subordinate Person membership changes (Branch 8)
        SELECT mgrPgm.[MemberID] AS [UserID]
        FROM @Changed AS c
        INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
            ON c.[PrincipalType] = N'Person'
           AND c.[MemberType] = N'User'
           AND rhc.[InheritanceScope] = N'Reporting'
           AND rhc.[DescendantUUID] = c.[PrincipalID]
           AND rhc.[Depth] > 0
        INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS mgrPgm
            ON mgrPgm.[PrincipalType] = N'Person'
           AND mgrPgm.[MemberType] = N'User'
           AND mgrPgm.[PrincipalHierarchyEntityID] = rhc.[EntityID]
           AND mgrPgm.[PrincipalID] = rhc.[AncestorUUID]
    ) AS src
    WHERE src.[UserID] IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM @Affected)
        RETURN;

    DECLARE @Json NVARCHAR(MAX) = N'[' + (
        SELECT STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO

-- Sync Trigger 5: RecordHierarchyClosure -> UserEffectivePrincipal
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgRecordHierarchyClosure_SyncUserEffectivePrincipal]
ON [${flyway:defaultSchema}].[RecordHierarchyClosure]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    DECLARE @Changed TABLE (
        [EntityID] UNIQUEIDENTIFIER NOT NULL,
        [InheritanceScope] NVARCHAR(50) NOT NULL,
        [AncestorUUID] UNIQUEIDENTIFIER NULL
    );
    INSERT INTO @Changed ([EntityID], [InheritanceScope], [AncestorUUID])
    SELECT DISTINCT [EntityID], [InheritanceScope], [AncestorUUID] FROM inserted WHERE [AncestorUUID] IS NOT NULL
    UNION
    SELECT DISTINCT [EntityID], [InheritanceScope], [AncestorUUID] FROM deleted WHERE [AncestorUUID] IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM @Changed)
        RETURN;

    DECLARE @Affected TABLE ([UserID] UNIQUEIDENTIFIER NOT NULL PRIMARY KEY);
    INSERT INTO @Affected ([UserID])
    SELECT DISTINCT src.[UserID]
    FROM (
        -- Branches 3 & 4: Employee Reporting closure
        SELECT u.[ID] AS [UserID]
        FROM @Changed AS c
        INNER JOIN [${flyway:defaultSchema}].[User] AS u
            ON c.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
           AND c.[InheritanceScope] = N'Reporting'
           AND u.[EmployeeID] = c.[AncestorUUID]

        UNION

        -- Branches 6 & 8: User PrincipalGroupMember hierarchy closure
        SELECT pgm.[MemberID] AS [UserID]
        FROM @Changed AS c
        INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
            ON pgm.[MemberType] = N'User'
           AND pgm.[PrincipalHierarchyEntityID] = c.[EntityID]
           AND pgm.[PrincipalID] = c.[AncestorUUID]
           AND (
               COALESCE(pgm.[PrincipalHierarchyScope], N'Default') = c.[InheritanceScope]
               OR (pgm.[PrincipalType] = N'Person' AND c.[InheritanceScope] = N'Reporting')
           )

        UNION

        -- Branch 7: Role PrincipalGroupMember hierarchy closure
        SELECT ur.[UserID] AS [UserID]
        FROM @Changed AS c
        INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
            ON pgm.[MemberType] = N'Role'
           AND pgm.[PrincipalHierarchyEntityID] = c.[EntityID]
           AND pgm.[PrincipalID] = c.[AncestorUUID]
           AND COALESCE(pgm.[PrincipalHierarchyScope], N'Default') = c.[InheritanceScope]
        INNER JOIN [${flyway:defaultSchema}].[UserRole] AS ur
            ON ur.[RoleID] = pgm.[MemberID]
    ) AS src
    WHERE src.[UserID] IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM @Affected)
        RETURN;

    DECLARE @Json NVARCHAR(MAX) = N'[' + (
        SELECT STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO

-- Initial backfill of UserEffectivePrincipal across all existing users
EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = NULL, @FullRebuild = 1;
GO

-- Backwards-compatibility: repoint fn_mj_rls_user_effective_principals to materialized UserEffectivePrincipal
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
    SELECT
        uep.[UserID],
        uep.[PrincipalType],
        uep.[PrincipalID],
        uep.[MaxVisibilityTier],
        uep.[ViaHierarchy]
    FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS uep
    WHERE uep.[UserID] = @UserID
      AND (uep.[ExpiresAt] IS NULL OR uep.[ExpiresAt] > GETUTCDATE());

    RETURN;
END;
GO

REVOKE SELECT ON [${flyway:defaultSchema}].[fn_mj_rls_user_effective_principals] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
GO

-- -----------------------------------------------------------------------------
-- 2. Graduate 15 Core Owner/Broadcast Entities to RecordGrant
-- -----------------------------------------------------------------------------

-- Policy Projection Trigger: MJ: AI Agent Runs (AIAgentRun)
GRANT SELECT ON [${flyway:defaultSchema}].[AIAgentRun] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentRun_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[AIAgentRun]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 87b1cf3834fbf2b6333573e397bed274045deaebab29133aa30bd0a2dd407a01
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('5190AF93-4C39-4429-BDAA-0AEB492A0256' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('5190AF93-4C39-4429-BDAA-0AEB492A0256' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: AI Agent Sessions (AIAgentSession)
GRANT SELECT ON [${flyway:defaultSchema}].[AIAgentSession] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentSession_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[AIAgentSession]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 23d9804adb3b4ea95554d6687bef44198ee03b3b099b6f8eefaba2c7cf26415a
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '17198778-E25A-4457-80AF-9E8C4961DC29'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('17198778-E25A-4457-80AF-9E8C4961DC29' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('17198778-E25A-4457-80AF-9E8C4961DC29' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: AI Agent User Policies (AIAgentUserPolicy)
GRANT SELECT ON [${flyway:defaultSchema}].[AIAgentUserPolicy] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgAIAgentUserPolicy_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[AIAgentUserPolicy]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: d5e3f84a99079e52f28fdf925ccde887535d9ca9e1e3c7684181c58bdb5a5b9d
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '62925804-D598-45A7-A338-B2604AE96F11'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('62925804-D598-45A7-A338-B2604AE96F11' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('62925804-D598-45A7-A338-B2604AE96F11' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: Notetaker Templates (NotetakerTemplate)
GRANT SELECT ON [${flyway:defaultSchema}].[NotetakerTemplate] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgNotetakerTemplate_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[NotetakerTemplate]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 6e8fb26f02fed5150b363950312c29a8b756aebdc7729452c89e95e23d379852
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [OwnerUserID] UNIQUEIDENTIFIER NULL, [Scope] NVARCHAR(20) NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [OwnerUserID], [Scope])
    SELECT [ID], [OwnerUserID], [Scope]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([OwnerUserID]) OR UPDATE([Scope]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '838842B0-BA47-4A3A-AD61-502F795A7D63'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[OwnerUserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[OwnerUserID]) IS NOT NULL
            UNION ALL
            SELECT
                CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'Public' AS NVARCHAR(50)) AS [PrincipalType],
                CAST(NULL AS UNIQUEIDENTIFIER) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(0 AS BIT) AS [CanUpdate],
                CAST(0 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(3 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND (i.[Scope] IN (N'System', N'Organization'))
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Applications (UserApplication)
GRANT SELECT ON [${flyway:defaultSchema}].[UserApplication] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserApplication_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserApplication]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 3ed7b3d685ded50503056263c5b5948fa463666f05480ad6e462bcd18190324b
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('EC238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('EC238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Connected Accounts (UserConnectedAccount)
GRANT SELECT ON [${flyway:defaultSchema}].[UserConnectedAccount] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccount_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserConnectedAccount]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 037fb78e22c0fd546e11265d27be2fb71fc3282395b465b8ba141ec02eedb208
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('B37E9516-3933-4B91-899B-9B192F025C71' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('B37E9516-3933-4B91-899B-9B192F025C71' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Connected Account Bindings (UserConnectedAccountBinding)
GRANT SELECT ON [${flyway:defaultSchema}].[UserConnectedAccountBinding] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserConnectedAccountBinding_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserConnectedAccountBinding]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: d14a9318c7fda168f91b7efbb404abc6e17aeb017b13d5f2e9e0863f7d991b30
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('4C1492B5-6101-4041-BAC1-91B0ADB5E622' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('4C1492B5-6101-4041-BAC1-91B0ADB5E622' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Favorites (UserFavorite)
GRANT SELECT ON [${flyway:defaultSchema}].[UserFavorite] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserFavorite_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserFavorite]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 3392369a615bb7c2ba5e61baa4e561205cc8bb286c25c50c90b8dc003f6f7218
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('D6238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('D6238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Notification Preferences (UserNotificationPreference)
GRANT SELECT ON [${flyway:defaultSchema}].[UserNotificationPreference] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserNotificationPreference_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserNotificationPreference]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 3d00bb97c572cb6e352c95eb940a91d03ea20f90ce4739b7add9918f902ff60b
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '4B35F25F-D5E7-4489-B722-29B75AF384A8'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('4B35F25F-D5E7-4489-B722-29B75AF384A8' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('4B35F25F-D5E7-4489-B722-29B75AF384A8' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Notifications (UserNotification)
GRANT SELECT ON [${flyway:defaultSchema}].[UserNotification] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserNotification_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserNotification]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 84871a2ff88a0458c337e3c1009a32fc7e8b232bd791ea63551c941a349772b7
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('14248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(0 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('14248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Record Logs (UserRecordLog)
GRANT SELECT ON [${flyway:defaultSchema}].[UserRecordLog] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserRecordLog_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserRecordLog]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 2ec630d1fcf725a9ddf86c885db7ef6670d9c01284481792905d3be56a0d4e22
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('E3238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('E3238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Settings (UserSetting)
GRANT SELECT ON [${flyway:defaultSchema}].[UserSetting] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserSetting_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserSetting]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 046f9ceeef89936cd997f494222aebf1e62d4ba0059744fb34d5e745e25aa558
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '2861DD69-94B4-475D-B3ED-F9663A25C58B'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('2861DD69-94B4-475D-B3ED-F9663A25C58B' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('2861DD69-94B4-475D-B3ED-F9663A25C58B' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: User Work Surface Preferences (UserWorkSurfacePreference)
GRANT SELECT ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgUserWorkSurfacePreference_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[UserWorkSurfacePreference]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: c2060f7c3cc2e95fc5a8de61bc858152c49747668475ce783b0016f681cb10d6
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('FE0748AD-CE46-4B79-AAAC-BD39B752F581' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('FE0748AD-CE46-4B79-AAAC-BD39B752F581' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: Work Activities (WorkActivity)
GRANT SELECT ON [${flyway:defaultSchema}].[WorkActivity] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgWorkActivity_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[WorkActivity]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 875556796d9e7b00aae80e83c7d153d9789f8d02aefa11884c2ce250b23b1457
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [OwnerUserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [OwnerUserID])
    SELECT [ID], [OwnerUserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([OwnerUserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('C3438C1A-E6C6-44D2-8B6B-C121681388A2' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[OwnerUserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('C3438C1A-E6C6-44D2-8B6B-C121681388A2' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[OwnerUserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Policy Projection Trigger: MJ: Workspaces (Workspace)
GRANT SELECT ON [${flyway:defaultSchema}].[Workspace] TO [mj_rls_trigger_exec];
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgWorkspace_ProjectEntityAccessPolicy]
ON [${flyway:defaultSchema}].[Workspace]
WITH EXECUTE AS N'mj_rls_trigger_exec'
AFTER INSERT, UPDATE, DELETE
AS
-- @mj-rls-policy-hash: 67b1bc5cf3d8cb955e9d59d2c5e1020bd2d4d8eb13576ea1f71da70800e1db70
BEGIN
    SET NOCOUNT ON;

    DECLARE @Ins TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, [UserID] UNIQUEIDENTIFIER NULL, PRIMARY KEY ([ID]));
    DECLARE @Del TABLE ([ID] UNIQUEIDENTIFIER NOT NULL, PRIMARY KEY ([ID]));

    INSERT INTO @Ins ([ID], [UserID])
    SELECT [ID], [UserID]
    FROM inserted;
    DECLARE @InsCount INT = @@ROWCOUNT;

    INSERT INTO @Del ([ID])
    SELECT [ID]
    FROM deleted;
    DECLARE @DelCount INT = @@ROWCOUNT;

    IF @InsCount = 0 AND @DelCount = 0
        RETURN;

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        IF NOT (UPDATE([ID]) OR UPDATE([UserID]))
            RETURN;
    END;

    DECLARE @AffectedKeys TABLE (SourceKey NVARCHAR(250) NOT NULL PRIMARY KEY);

    IF @InsCount > 0 AND @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM (
            SELECT [ID] FROM @Del
            UNION ALL
            SELECT [ID] FROM @Ins
        ) AS src;
    END
    ELSE IF @DelCount > 0
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Del AS src;
    END
    ELSE
    BEGIN
        INSERT INTO @AffectedKeys (SourceKey)
        SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), src.[ID]))
        FROM @Ins AS src;
    END;

    DELETE rag
    FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS rag
    INNER JOIN @AffectedKeys AS ak
        ON rag.[SourceRecordKey] = ak.SourceKey
    WHERE rag.[SourceEntityID] = '0E248F34-2837-EF11-86D4-6045BDEE16E6'
      AND rag.[SourceKind] IN (N'Owner');

    IF @InsCount > 0
    BEGIN
        INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
            ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
             [CanRead], [CanUpdate], [CanDelete], [CanShare],
             [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
             [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
        SELECT
            u.[EntityID],
            u.[RecordUUID],
            u.[RecordKey],
            u.[PrincipalType],
            u.[PrincipalID],
            CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
            CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
            CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
            CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
            u.[SourceKind],
            u.[SourceEntityID],
            u.[SourceRecordKey],
            MAX(u.[ExpiresAt])
        FROM (
            SELECT
                CAST('0E248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
                i.[ID] AS [RecordUUID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [RecordKey],
                CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
                TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) AS [PrincipalID],
                CAST(1 AS BIT) AS [CanRead],
                CAST(1 AS BIT) AS [CanUpdate],
                CAST(1 AS BIT) AS [CanDelete],
                CAST(0 AS BIT) AS [CanShare],
                CAST(0 AS TINYINT) AS [MaxVisibilityTier],
                CAST(0 AS BIT) AS [InheritUpHierarchy],
                CAST(1 AS BIT) AS [PropagatesToLinked],
                CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
                CAST('0E248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
                LOWER(CONVERT(NVARCHAR(36), i.[ID])) AS [SourceRecordKey],
                CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
            FROM @Ins AS i
            WHERE i.[ID] IS NOT NULL
  AND DATALENGTH(LOWER(CONVERT(NVARCHAR(36), i.[ID]))) > 0
  AND TRY_CONVERT(UNIQUEIDENTIFIER, i.[UserID]) IS NOT NULL
        ) AS u
        GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];
    END;
END;
GO

-- Idempotent RecordAccessGrant Backfill for 15 Graduated Core Entities
EXECUTE AS USER = N'mj_rls_trigger_exec';

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('5190AF93-4C39-4429-BDAA-0AEB492A0256' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('5190AF93-4C39-4429-BDAA-0AEB492A0256' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[AIAgentRun] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '17198778-E25A-4457-80AF-9E8C4961DC29'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('17198778-E25A-4457-80AF-9E8C4961DC29' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('17198778-E25A-4457-80AF-9E8C4961DC29' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[AIAgentSession] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '62925804-D598-45A7-A338-B2604AE96F11'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('62925804-D598-45A7-A338-B2604AE96F11' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('62925804-D598-45A7-A338-B2604AE96F11' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[AIAgentUserPolicy] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '838842B0-BA47-4A3A-AD61-502F795A7D63'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[OwnerUserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[NotetakerTemplate] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[OwnerUserID]) IS NOT NULL
    UNION ALL
    SELECT
        CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'Public' AS NVARCHAR(50)) AS [PrincipalType],
        CAST(NULL AS UNIQUEIDENTIFIER) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(0 AS BIT) AS [CanUpdate],
        CAST(0 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(3 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('838842B0-BA47-4A3A-AD61-502F795A7D63' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[NotetakerTemplate] AS src
    WHERE src.[ID] IS NOT NULL
      AND src.[Scope] IN (N'System', N'Organization')
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('EC238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('EC238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserApplication] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('B37E9516-3933-4B91-899B-9B192F025C71' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('B37E9516-3933-4B91-899B-9B192F025C71' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserConnectedAccount] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('4C1492B5-6101-4041-BAC1-91B0ADB5E622' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('4C1492B5-6101-4041-BAC1-91B0ADB5E622' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserConnectedAccountBinding] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('D6238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('D6238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserFavorite] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '4B35F25F-D5E7-4489-B722-29B75AF384A8'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('4B35F25F-D5E7-4489-B722-29B75AF384A8' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('4B35F25F-D5E7-4489-B722-29B75AF384A8' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserNotificationPreference] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('14248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(0 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('14248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserNotification] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('E3238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('E3238F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserRecordLog] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '2861DD69-94B4-475D-B3ED-F9663A25C58B'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('2861DD69-94B4-475D-B3ED-F9663A25C58B' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('2861DD69-94B4-475D-B3ED-F9663A25C58B' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserSetting] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('FE0748AD-CE46-4B79-AAAC-BD39B752F581' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('FE0748AD-CE46-4B79-AAAC-BD39B752F581' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[UserWorkSurfacePreference] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('C3438C1A-E6C6-44D2-8B6B-C121681388A2' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[OwnerUserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('C3438C1A-E6C6-44D2-8B6B-C121681388A2' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[WorkActivity] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[OwnerUserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant]
WHERE [SourceEntityID] = '0E248F34-2837-EF11-86D4-6045BDEE16E6'
  AND [SourceKind] = N'Owner';
INSERT INTO [${flyway:defaultSchema}].[RecordAccessGrant]
    ([EntityID], [RecordUUID], [RecordKey], [PrincipalType], [PrincipalID],
     [CanRead], [CanUpdate], [CanDelete], [CanShare],
     [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked],
     [SourceKind], [SourceEntityID], [SourceRecordKey], [ExpiresAt])
SELECT
    u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID],
    CAST(MAX(CAST(u.[CanRead] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanUpdate] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanDelete] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[CanShare] AS TINYINT)) AS BIT),
    CAST(MAX(u.[MaxVisibilityTier]) AS TINYINT),
    CAST(MAX(CAST(u.[InheritUpHierarchy] AS TINYINT)) AS BIT),
    CAST(MAX(CAST(u.[PropagatesToLinked] AS TINYINT)) AS BIT),
    u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey], MAX(u.[ExpiresAt])
FROM (
    SELECT
        CAST('0E248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [EntityID],
        src.[ID] AS [RecordUUID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [RecordKey],
        CAST(N'User' AS NVARCHAR(50)) AS [PrincipalType],
        TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) AS [PrincipalID],
        CAST(1 AS BIT) AS [CanRead],
        CAST(1 AS BIT) AS [CanUpdate],
        CAST(1 AS BIT) AS [CanDelete],
        CAST(0 AS BIT) AS [CanShare],
        CAST(0 AS TINYINT) AS [MaxVisibilityTier],
        CAST(0 AS BIT) AS [InheritUpHierarchy],
        CAST(1 AS BIT) AS [PropagatesToLinked],
        CAST(N'Owner' AS NVARCHAR(30)) AS [SourceKind],
        CAST('0E248F34-2837-EF11-86D4-6045BDEE16E6' AS UNIQUEIDENTIFIER) AS [SourceEntityID],
        LOWER(CONVERT(NVARCHAR(36), src.[ID])) AS [SourceRecordKey],
        CAST(NULL AS DATETIMEOFFSET(7)) AS [ExpiresAt]
    FROM [${flyway:defaultSchema}].[Workspace] AS src
    WHERE src.[ID] IS NOT NULL
      AND TRY_CONVERT(UNIQUEIDENTIFIER, src.[UserID]) IS NOT NULL
) AS u
GROUP BY u.[EntityID], u.[RecordUUID], u.[RecordKey], u.[PrincipalType], u.[PrincipalID], u.[SourceKind], u.[SourceEntityID], u.[SourceRecordKey];

REVERT;
GO

UPDATE [${flyway:defaultSchema}].[Entity]
SET [RecordAccessModel] = N'RecordGrant'
WHERE [Name] IN (
    N'MJ: AI Agent Runs',
    N'MJ: AI Agent Sessions',
    N'MJ: AI Agent User Policies',
    N'MJ: Notetaker Templates',
    N'MJ: User Applications',
    N'MJ: User Connected Accounts',
    N'MJ: User Connected Account Bindings',
    N'MJ: User Favorites',
    N'MJ: User Notification Preferences',
    N'MJ: User Notifications',
    N'MJ: User Record Logs',
    N'MJ: User Settings',
    N'MJ: User Work Surface Preferences',
    N'MJ: Work Activities',
    N'MJ: Workspaces'
);
GO

-- -----------------------------------------------------------------------------
-- 3. Pillar 4 Filtered Covering Indexes
-- -----------------------------------------------------------------------------
CREATE NONCLUSTERED INDEX [IDX_RLS_AIAgentRunStep_TargetLogID_StepType]
    ON [${flyway:defaultSchema}].[AIAgentRunStep] ([TargetLogID], [StepType])
    INCLUDE ([AgentRunID])
    WHERE [TargetLogID] IS NOT NULL;
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_FileEntityRecordLink_FileID_EntityID_RecordUUID]
    ON [${flyway:defaultSchema}].[FileEntityRecordLink] ([FileID], [EntityID], [RecordUUID]);
GO

CREATE NONCLUSTERED INDEX [IDX_RLS_Conversation_ExternalID_Active]
    ON [${flyway:defaultSchema}].[Conversation] ([ExternalID])
    INCLUDE ([ParentID], [__mj_DeletedAt])
    WHERE [ExternalID] IS NOT NULL;
GO

-- -----------------------------------------------------------------------------
-- 4. Pillar 4 Hot-Path spCreate* Procedures (@__mj_InsertedID Scalar Return)
--    Uses CREATE OR ALTER PROCEDURE to preserve all existing GRANT EXECUTE rules.
-- -----------------------------------------------------------------------------
CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spCreateAIPromptRun]
    @ID uniqueidentifier = NULL,
    @PromptID uniqueidentifier,
    @ModelID uniqueidentifier,
    @VendorID uniqueidentifier,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @ConfigurationID_Clear bit = 0,
    @ConfigurationID uniqueidentifier = NULL,
    @RunAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @ExecutionTimeMS_Clear bit = 0,
    @ExecutionTimeMS int = NULL,
    @Messages_Clear bit = 0,
    @Messages nvarchar(MAX) = NULL,
    @Result_Clear bit = 0,
    @Result nvarchar(MAX) = NULL,
    @TokensUsed_Clear bit = 0,
    @TokensUsed int = NULL,
    @TokensPrompt_Clear bit = 0,
    @TokensPrompt int = NULL,
    @TokensCompletion_Clear bit = 0,
    @TokensCompletion int = NULL,
    @TotalCost_Clear bit = 0,
    @TotalCost decimal(19, 8) = NULL,
    @Success bit = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @RunType nvarchar(20) = NULL,
    @ExecutionOrder_Clear bit = 0,
    @ExecutionOrder int = NULL,
    @Cost_Clear bit = 0,
    @Cost decimal(19, 8) = NULL,
    @CostCurrency_Clear bit = 0,
    @CostCurrency nvarchar(10) = NULL,
    @TokensUsedRollup_Clear bit = 0,
    @TokensUsedRollup int = NULL,
    @TokensPromptRollup_Clear bit = 0,
    @TokensPromptRollup int = NULL,
    @TokensCompletionRollup_Clear bit = 0,
    @TokensCompletionRollup int = NULL,
    @Temperature_Clear bit = 0,
    @Temperature decimal(3, 2) = NULL,
    @TopP_Clear bit = 0,
    @TopP decimal(3, 2) = NULL,
    @TopK_Clear bit = 0,
    @TopK int = NULL,
    @MinP_Clear bit = 0,
    @MinP decimal(3, 2) = NULL,
    @FrequencyPenalty_Clear bit = 0,
    @FrequencyPenalty decimal(3, 2) = NULL,
    @PresencePenalty_Clear bit = 0,
    @PresencePenalty decimal(3, 2) = NULL,
    @Seed_Clear bit = 0,
    @Seed int = NULL,
    @StopSequences_Clear bit = 0,
    @StopSequences nvarchar(MAX) = NULL,
    @ResponseFormat_Clear bit = 0,
    @ResponseFormat nvarchar(50) = NULL,
    @LogProbs_Clear bit = 0,
    @LogProbs bit = NULL,
    @TopLogProbs_Clear bit = 0,
    @TopLogProbs int = NULL,
    @DescendantCost_Clear bit = 0,
    @DescendantCost decimal(19, 8) = NULL,
    @ValidationAttemptCount_Clear bit = 0,
    @ValidationAttemptCount int = NULL,
    @SuccessfulValidationCount_Clear bit = 0,
    @SuccessfulValidationCount int = NULL,
    @FinalValidationPassed_Clear bit = 0,
    @FinalValidationPassed bit = NULL,
    @ValidationBehavior_Clear bit = 0,
    @ValidationBehavior nvarchar(50) = NULL,
    @RetryStrategy_Clear bit = 0,
    @RetryStrategy nvarchar(50) = NULL,
    @MaxRetriesConfigured_Clear bit = 0,
    @MaxRetriesConfigured int = NULL,
    @FinalValidationError_Clear bit = 0,
    @FinalValidationError nvarchar(500) = NULL,
    @ValidationErrorCount_Clear bit = 0,
    @ValidationErrorCount int = NULL,
    @CommonValidationError_Clear bit = 0,
    @CommonValidationError nvarchar(255) = NULL,
    @FirstAttemptAt_Clear bit = 0,
    @FirstAttemptAt datetimeoffset = NULL,
    @LastAttemptAt_Clear bit = 0,
    @LastAttemptAt datetimeoffset = NULL,
    @TotalRetryDurationMS_Clear bit = 0,
    @TotalRetryDurationMS int = NULL,
    @ValidationAttempts_Clear bit = 0,
    @ValidationAttempts nvarchar(MAX) = NULL,
    @ValidationSummary_Clear bit = 0,
    @ValidationSummary nvarchar(MAX) = NULL,
    @FailoverAttempts_Clear bit = 0,
    @FailoverAttempts int = NULL,
    @FailoverErrors_Clear bit = 0,
    @FailoverErrors nvarchar(MAX) = NULL,
    @FailoverDurations_Clear bit = 0,
    @FailoverDurations nvarchar(MAX) = NULL,
    @OriginalModelID_Clear bit = 0,
    @OriginalModelID uniqueidentifier = NULL,
    @OriginalRequestStartTime_Clear bit = 0,
    @OriginalRequestStartTime datetimeoffset = NULL,
    @TotalFailoverDuration_Clear bit = 0,
    @TotalFailoverDuration int = NULL,
    @RerunFromPromptRunID_Clear bit = 0,
    @RerunFromPromptRunID uniqueidentifier = NULL,
    @ModelSelection_Clear bit = 0,
    @ModelSelection nvarchar(MAX) = NULL,
    @Status nvarchar(50) = NULL,
    @Cancelled bit = NULL,
    @CancellationReason_Clear bit = 0,
    @CancellationReason nvarchar(MAX) = NULL,
    @ModelPowerRank_Clear bit = 0,
    @ModelPowerRank int = NULL,
    @SelectionStrategy_Clear bit = 0,
    @SelectionStrategy nvarchar(50) = NULL,
    @CacheHit bit = NULL,
    @CacheKey_Clear bit = 0,
    @CacheKey nvarchar(500) = NULL,
    @JudgeID_Clear bit = 0,
    @JudgeID uniqueidentifier = NULL,
    @JudgeScore_Clear bit = 0,
    @JudgeScore float(53) = NULL,
    @WasSelectedResult bit = NULL,
    @StreamingEnabled bit = NULL,
    @FirstTokenTime_Clear bit = 0,
    @FirstTokenTime int = NULL,
    @ErrorDetails_Clear bit = 0,
    @ErrorDetails nvarchar(MAX) = NULL,
    @ChildPromptID_Clear bit = 0,
    @ChildPromptID uniqueidentifier = NULL,
    @QueueTime_Clear bit = 0,
    @QueueTime int = NULL,
    @PromptTime_Clear bit = 0,
    @PromptTime int = NULL,
    @CompletionTime_Clear bit = 0,
    @CompletionTime int = NULL,
    @ModelSpecificResponseDetails_Clear bit = 0,
    @ModelSpecificResponseDetails nvarchar(MAX) = NULL,
    @EffortLevel_Clear bit = 0,
    @EffortLevel int = NULL,
    @RunName_Clear bit = 0,
    @RunName nvarchar(255) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @AssistantPrefill_Clear bit = 0,
    @AssistantPrefill nvarchar(MAX) = NULL,
    @TokensCacheRead_Clear bit = 0,
    @TokensCacheRead int = NULL,
    @TokensCacheWrite_Clear bit = 0,
    @TokensCacheWrite int = NULL,
    @TokensCacheReadRollup_Clear bit = 0,
    @TokensCacheReadRollup int = NULL,
    @TokensCacheWriteRollup_Clear bit = 0,
    @TokensCacheWriteRollup int = NULL,
    @InputUnitsUsed_Clear bit = 0,
    @InputUnitsUsed decimal(19, 8) = NULL,
    @OutputUnitsUsed_Clear bit = 0,
    @OutputUnitsUsed decimal(19, 8) = NULL,
    @UsageTypeID_Clear bit = 0,
    @UsageTypeID uniqueidentifier = NULL,
    @ToolCallingMode_Clear bit = 0,
    @ToolCallingMode nvarchar(25) = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIPromptRun]
            (
                [ID],
                [PromptID],
                [ModelID],
                [VendorID],
                [AgentID],
                [ConfigurationID],
                [RunAt],
                [CompletedAt],
                [ExecutionTimeMS],
                [Messages],
                [Result],
                [TokensUsed],
                [TokensPrompt],
                [TokensCompletion],
                [TotalCost],
                [Success],
                [ErrorMessage],
                [ParentID],
                [RunType],
                [ExecutionOrder],
                [Cost],
                [CostCurrency],
                [TokensUsedRollup],
                [TokensPromptRollup],
                [TokensCompletionRollup],
                [Temperature],
                [TopP],
                [TopK],
                [MinP],
                [FrequencyPenalty],
                [PresencePenalty],
                [Seed],
                [StopSequences],
                [ResponseFormat],
                [LogProbs],
                [TopLogProbs],
                [DescendantCost],
                [ValidationAttemptCount],
                [SuccessfulValidationCount],
                [FinalValidationPassed],
                [ValidationBehavior],
                [RetryStrategy],
                [MaxRetriesConfigured],
                [FinalValidationError],
                [ValidationErrorCount],
                [CommonValidationError],
                [FirstAttemptAt],
                [LastAttemptAt],
                [TotalRetryDurationMS],
                [ValidationAttempts],
                [ValidationSummary],
                [FailoverAttempts],
                [FailoverErrors],
                [FailoverDurations],
                [OriginalModelID],
                [OriginalRequestStartTime],
                [TotalFailoverDuration],
                [RerunFromPromptRunID],
                [ModelSelection],
                [Status],
                [Cancelled],
                [CancellationReason],
                [ModelPowerRank],
                [SelectionStrategy],
                [CacheHit],
                [CacheKey],
                [JudgeID],
                [JudgeScore],
                [WasSelectedResult],
                [StreamingEnabled],
                [FirstTokenTime],
                [ErrorDetails],
                [ChildPromptID],
                [QueueTime],
                [PromptTime],
                [CompletionTime],
                [ModelSpecificResponseDetails],
                [EffortLevel],
                [RunName],
                [Comments],
                [TestRunID],
                [AssistantPrefill],
                [TokensCacheRead],
                [TokensCacheWrite],
                [TokensCacheReadRollup],
                [TokensCacheWriteRollup],
                [InputUnitsUsed],
                [OutputUnitsUsed],
                [UsageTypeID],
                [ToolCallingMode],
                [UserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @PromptID,
                @ModelID,
                @VendorID,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @ConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationID, NULL) END,
                ISNULL(@RunAt, sysdatetimeoffset()),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @ExecutionTimeMS_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionTimeMS, NULL) END,
                CASE WHEN @Messages_Clear = 1 THEN NULL ELSE ISNULL(@Messages, NULL) END,
                CASE WHEN @Result_Clear = 1 THEN NULL ELSE ISNULL(@Result, NULL) END,
                CASE WHEN @TokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TokensUsed, NULL) END,
                CASE WHEN @TokensPrompt_Clear = 1 THEN NULL ELSE ISNULL(@TokensPrompt, NULL) END,
                CASE WHEN @TokensCompletion_Clear = 1 THEN NULL ELSE ISNULL(@TokensCompletion, NULL) END,
                CASE WHEN @TotalCost_Clear = 1 THEN NULL ELSE ISNULL(@TotalCost, NULL) END,
                ISNULL(@Success, 0),
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                ISNULL(@RunType, 'Single'),
                CASE WHEN @ExecutionOrder_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionOrder, NULL) END,
                CASE WHEN @Cost_Clear = 1 THEN NULL ELSE ISNULL(@Cost, NULL) END,
                CASE WHEN @CostCurrency_Clear = 1 THEN NULL ELSE ISNULL(@CostCurrency, NULL) END,
                CASE WHEN @TokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensUsedRollup, NULL) END,
                CASE WHEN @TokensPromptRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensPromptRollup, NULL) END,
                CASE WHEN @TokensCompletionRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCompletionRollup, NULL) END,
                CASE WHEN @Temperature_Clear = 1 THEN NULL ELSE ISNULL(@Temperature, NULL) END,
                CASE WHEN @TopP_Clear = 1 THEN NULL ELSE ISNULL(@TopP, NULL) END,
                CASE WHEN @TopK_Clear = 1 THEN NULL ELSE ISNULL(@TopK, NULL) END,
                CASE WHEN @MinP_Clear = 1 THEN NULL ELSE ISNULL(@MinP, NULL) END,
                CASE WHEN @FrequencyPenalty_Clear = 1 THEN NULL ELSE ISNULL(@FrequencyPenalty, NULL) END,
                CASE WHEN @PresencePenalty_Clear = 1 THEN NULL ELSE ISNULL(@PresencePenalty, NULL) END,
                CASE WHEN @Seed_Clear = 1 THEN NULL ELSE ISNULL(@Seed, NULL) END,
                CASE WHEN @StopSequences_Clear = 1 THEN NULL ELSE ISNULL(@StopSequences, NULL) END,
                CASE WHEN @ResponseFormat_Clear = 1 THEN NULL ELSE ISNULL(@ResponseFormat, NULL) END,
                CASE WHEN @LogProbs_Clear = 1 THEN NULL ELSE ISNULL(@LogProbs, NULL) END,
                CASE WHEN @TopLogProbs_Clear = 1 THEN NULL ELSE ISNULL(@TopLogProbs, NULL) END,
                CASE WHEN @DescendantCost_Clear = 1 THEN NULL ELSE ISNULL(@DescendantCost, NULL) END,
                CASE WHEN @ValidationAttemptCount_Clear = 1 THEN NULL ELSE ISNULL(@ValidationAttemptCount, NULL) END,
                CASE WHEN @SuccessfulValidationCount_Clear = 1 THEN NULL ELSE ISNULL(@SuccessfulValidationCount, NULL) END,
                CASE WHEN @FinalValidationPassed_Clear = 1 THEN NULL ELSE ISNULL(@FinalValidationPassed, NULL) END,
                CASE WHEN @ValidationBehavior_Clear = 1 THEN NULL ELSE ISNULL(@ValidationBehavior, NULL) END,
                CASE WHEN @RetryStrategy_Clear = 1 THEN NULL ELSE ISNULL(@RetryStrategy, NULL) END,
                CASE WHEN @MaxRetriesConfigured_Clear = 1 THEN NULL ELSE ISNULL(@MaxRetriesConfigured, NULL) END,
                CASE WHEN @FinalValidationError_Clear = 1 THEN NULL ELSE ISNULL(@FinalValidationError, NULL) END,
                CASE WHEN @ValidationErrorCount_Clear = 1 THEN NULL ELSE ISNULL(@ValidationErrorCount, NULL) END,
                CASE WHEN @CommonValidationError_Clear = 1 THEN NULL ELSE ISNULL(@CommonValidationError, NULL) END,
                CASE WHEN @FirstAttemptAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstAttemptAt, NULL) END,
                CASE WHEN @LastAttemptAt_Clear = 1 THEN NULL ELSE ISNULL(@LastAttemptAt, NULL) END,
                CASE WHEN @TotalRetryDurationMS_Clear = 1 THEN NULL ELSE ISNULL(@TotalRetryDurationMS, NULL) END,
                CASE WHEN @ValidationAttempts_Clear = 1 THEN NULL ELSE ISNULL(@ValidationAttempts, NULL) END,
                CASE WHEN @ValidationSummary_Clear = 1 THEN NULL ELSE ISNULL(@ValidationSummary, NULL) END,
                CASE WHEN @FailoverAttempts_Clear = 1 THEN NULL ELSE ISNULL(@FailoverAttempts, 0) END,
                CASE WHEN @FailoverErrors_Clear = 1 THEN NULL ELSE ISNULL(@FailoverErrors, NULL) END,
                CASE WHEN @FailoverDurations_Clear = 1 THEN NULL ELSE ISNULL(@FailoverDurations, NULL) END,
                CASE WHEN @OriginalModelID_Clear = 1 THEN NULL ELSE ISNULL(@OriginalModelID, NULL) END,
                CASE WHEN @OriginalRequestStartTime_Clear = 1 THEN NULL ELSE ISNULL(@OriginalRequestStartTime, NULL) END,
                CASE WHEN @TotalFailoverDuration_Clear = 1 THEN NULL ELSE ISNULL(@TotalFailoverDuration, NULL) END,
                CASE WHEN @RerunFromPromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@RerunFromPromptRunID, NULL) END,
                CASE WHEN @ModelSelection_Clear = 1 THEN NULL ELSE ISNULL(@ModelSelection, NULL) END,
                ISNULL(@Status, 'Pending'),
                ISNULL(@Cancelled, 0),
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                CASE WHEN @ModelPowerRank_Clear = 1 THEN NULL ELSE ISNULL(@ModelPowerRank, NULL) END,
                CASE WHEN @SelectionStrategy_Clear = 1 THEN NULL ELSE ISNULL(@SelectionStrategy, NULL) END,
                ISNULL(@CacheHit, 0),
                CASE WHEN @CacheKey_Clear = 1 THEN NULL ELSE ISNULL(@CacheKey, NULL) END,
                CASE WHEN @JudgeID_Clear = 1 THEN NULL ELSE ISNULL(@JudgeID, NULL) END,
                CASE WHEN @JudgeScore_Clear = 1 THEN NULL ELSE ISNULL(@JudgeScore, NULL) END,
                ISNULL(@WasSelectedResult, 0),
                ISNULL(@StreamingEnabled, 0),
                CASE WHEN @FirstTokenTime_Clear = 1 THEN NULL ELSE ISNULL(@FirstTokenTime, NULL) END,
                CASE WHEN @ErrorDetails_Clear = 1 THEN NULL ELSE ISNULL(@ErrorDetails, NULL) END,
                CASE WHEN @ChildPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ChildPromptID, NULL) END,
                CASE WHEN @QueueTime_Clear = 1 THEN NULL ELSE ISNULL(@QueueTime, NULL) END,
                CASE WHEN @PromptTime_Clear = 1 THEN NULL ELSE ISNULL(@PromptTime, NULL) END,
                CASE WHEN @CompletionTime_Clear = 1 THEN NULL ELSE ISNULL(@CompletionTime, NULL) END,
                CASE WHEN @ModelSpecificResponseDetails_Clear = 1 THEN NULL ELSE ISNULL(@ModelSpecificResponseDetails, NULL) END,
                CASE WHEN @EffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@EffortLevel, NULL) END,
                CASE WHEN @RunName_Clear = 1 THEN NULL ELSE ISNULL(@RunName, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @AssistantPrefill_Clear = 1 THEN NULL ELSE ISNULL(@AssistantPrefill, NULL) END,
                CASE WHEN @TokensCacheRead_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheRead, NULL) END,
                CASE WHEN @TokensCacheWrite_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheWrite, NULL) END,
                CASE WHEN @TokensCacheReadRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheReadRollup, NULL) END,
                CASE WHEN @TokensCacheWriteRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheWriteRollup, NULL) END,
                CASE WHEN @InputUnitsUsed_Clear = 1 THEN NULL ELSE ISNULL(@InputUnitsUsed, NULL) END,
                CASE WHEN @OutputUnitsUsed_Clear = 1 THEN NULL ELSE ISNULL(@OutputUnitsUsed, NULL) END,
                CASE WHEN @UsageTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UsageTypeID, NULL) END,
                CASE WHEN @ToolCallingMode_Clear = 1 THEN NULL ELSE ISNULL(@ToolCallingMode, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIPromptRun]
            (
                [PromptID],
                [ModelID],
                [VendorID],
                [AgentID],
                [ConfigurationID],
                [RunAt],
                [CompletedAt],
                [ExecutionTimeMS],
                [Messages],
                [Result],
                [TokensUsed],
                [TokensPrompt],
                [TokensCompletion],
                [TotalCost],
                [Success],
                [ErrorMessage],
                [ParentID],
                [RunType],
                [ExecutionOrder],
                [Cost],
                [CostCurrency],
                [TokensUsedRollup],
                [TokensPromptRollup],
                [TokensCompletionRollup],
                [Temperature],
                [TopP],
                [TopK],
                [MinP],
                [FrequencyPenalty],
                [PresencePenalty],
                [Seed],
                [StopSequences],
                [ResponseFormat],
                [LogProbs],
                [TopLogProbs],
                [DescendantCost],
                [ValidationAttemptCount],
                [SuccessfulValidationCount],
                [FinalValidationPassed],
                [ValidationBehavior],
                [RetryStrategy],
                [MaxRetriesConfigured],
                [FinalValidationError],
                [ValidationErrorCount],
                [CommonValidationError],
                [FirstAttemptAt],
                [LastAttemptAt],
                [TotalRetryDurationMS],
                [ValidationAttempts],
                [ValidationSummary],
                [FailoverAttempts],
                [FailoverErrors],
                [FailoverDurations],
                [OriginalModelID],
                [OriginalRequestStartTime],
                [TotalFailoverDuration],
                [RerunFromPromptRunID],
                [ModelSelection],
                [Status],
                [Cancelled],
                [CancellationReason],
                [ModelPowerRank],
                [SelectionStrategy],
                [CacheHit],
                [CacheKey],
                [JudgeID],
                [JudgeScore],
                [WasSelectedResult],
                [StreamingEnabled],
                [FirstTokenTime],
                [ErrorDetails],
                [ChildPromptID],
                [QueueTime],
                [PromptTime],
                [CompletionTime],
                [ModelSpecificResponseDetails],
                [EffortLevel],
                [RunName],
                [Comments],
                [TestRunID],
                [AssistantPrefill],
                [TokensCacheRead],
                [TokensCacheWrite],
                [TokensCacheReadRollup],
                [TokensCacheWriteRollup],
                [InputUnitsUsed],
                [OutputUnitsUsed],
                [UsageTypeID],
                [ToolCallingMode],
                [UserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @PromptID,
                @ModelID,
                @VendorID,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @ConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@ConfigurationID, NULL) END,
                ISNULL(@RunAt, sysdatetimeoffset()),
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @ExecutionTimeMS_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionTimeMS, NULL) END,
                CASE WHEN @Messages_Clear = 1 THEN NULL ELSE ISNULL(@Messages, NULL) END,
                CASE WHEN @Result_Clear = 1 THEN NULL ELSE ISNULL(@Result, NULL) END,
                CASE WHEN @TokensUsed_Clear = 1 THEN NULL ELSE ISNULL(@TokensUsed, NULL) END,
                CASE WHEN @TokensPrompt_Clear = 1 THEN NULL ELSE ISNULL(@TokensPrompt, NULL) END,
                CASE WHEN @TokensCompletion_Clear = 1 THEN NULL ELSE ISNULL(@TokensCompletion, NULL) END,
                CASE WHEN @TotalCost_Clear = 1 THEN NULL ELSE ISNULL(@TotalCost, NULL) END,
                ISNULL(@Success, 0),
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                ISNULL(@RunType, 'Single'),
                CASE WHEN @ExecutionOrder_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionOrder, NULL) END,
                CASE WHEN @Cost_Clear = 1 THEN NULL ELSE ISNULL(@Cost, NULL) END,
                CASE WHEN @CostCurrency_Clear = 1 THEN NULL ELSE ISNULL(@CostCurrency, NULL) END,
                CASE WHEN @TokensUsedRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensUsedRollup, NULL) END,
                CASE WHEN @TokensPromptRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensPromptRollup, NULL) END,
                CASE WHEN @TokensCompletionRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCompletionRollup, NULL) END,
                CASE WHEN @Temperature_Clear = 1 THEN NULL ELSE ISNULL(@Temperature, NULL) END,
                CASE WHEN @TopP_Clear = 1 THEN NULL ELSE ISNULL(@TopP, NULL) END,
                CASE WHEN @TopK_Clear = 1 THEN NULL ELSE ISNULL(@TopK, NULL) END,
                CASE WHEN @MinP_Clear = 1 THEN NULL ELSE ISNULL(@MinP, NULL) END,
                CASE WHEN @FrequencyPenalty_Clear = 1 THEN NULL ELSE ISNULL(@FrequencyPenalty, NULL) END,
                CASE WHEN @PresencePenalty_Clear = 1 THEN NULL ELSE ISNULL(@PresencePenalty, NULL) END,
                CASE WHEN @Seed_Clear = 1 THEN NULL ELSE ISNULL(@Seed, NULL) END,
                CASE WHEN @StopSequences_Clear = 1 THEN NULL ELSE ISNULL(@StopSequences, NULL) END,
                CASE WHEN @ResponseFormat_Clear = 1 THEN NULL ELSE ISNULL(@ResponseFormat, NULL) END,
                CASE WHEN @LogProbs_Clear = 1 THEN NULL ELSE ISNULL(@LogProbs, NULL) END,
                CASE WHEN @TopLogProbs_Clear = 1 THEN NULL ELSE ISNULL(@TopLogProbs, NULL) END,
                CASE WHEN @DescendantCost_Clear = 1 THEN NULL ELSE ISNULL(@DescendantCost, NULL) END,
                CASE WHEN @ValidationAttemptCount_Clear = 1 THEN NULL ELSE ISNULL(@ValidationAttemptCount, NULL) END,
                CASE WHEN @SuccessfulValidationCount_Clear = 1 THEN NULL ELSE ISNULL(@SuccessfulValidationCount, NULL) END,
                CASE WHEN @FinalValidationPassed_Clear = 1 THEN NULL ELSE ISNULL(@FinalValidationPassed, NULL) END,
                CASE WHEN @ValidationBehavior_Clear = 1 THEN NULL ELSE ISNULL(@ValidationBehavior, NULL) END,
                CASE WHEN @RetryStrategy_Clear = 1 THEN NULL ELSE ISNULL(@RetryStrategy, NULL) END,
                CASE WHEN @MaxRetriesConfigured_Clear = 1 THEN NULL ELSE ISNULL(@MaxRetriesConfigured, NULL) END,
                CASE WHEN @FinalValidationError_Clear = 1 THEN NULL ELSE ISNULL(@FinalValidationError, NULL) END,
                CASE WHEN @ValidationErrorCount_Clear = 1 THEN NULL ELSE ISNULL(@ValidationErrorCount, NULL) END,
                CASE WHEN @CommonValidationError_Clear = 1 THEN NULL ELSE ISNULL(@CommonValidationError, NULL) END,
                CASE WHEN @FirstAttemptAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstAttemptAt, NULL) END,
                CASE WHEN @LastAttemptAt_Clear = 1 THEN NULL ELSE ISNULL(@LastAttemptAt, NULL) END,
                CASE WHEN @TotalRetryDurationMS_Clear = 1 THEN NULL ELSE ISNULL(@TotalRetryDurationMS, NULL) END,
                CASE WHEN @ValidationAttempts_Clear = 1 THEN NULL ELSE ISNULL(@ValidationAttempts, NULL) END,
                CASE WHEN @ValidationSummary_Clear = 1 THEN NULL ELSE ISNULL(@ValidationSummary, NULL) END,
                CASE WHEN @FailoverAttempts_Clear = 1 THEN NULL ELSE ISNULL(@FailoverAttempts, 0) END,
                CASE WHEN @FailoverErrors_Clear = 1 THEN NULL ELSE ISNULL(@FailoverErrors, NULL) END,
                CASE WHEN @FailoverDurations_Clear = 1 THEN NULL ELSE ISNULL(@FailoverDurations, NULL) END,
                CASE WHEN @OriginalModelID_Clear = 1 THEN NULL ELSE ISNULL(@OriginalModelID, NULL) END,
                CASE WHEN @OriginalRequestStartTime_Clear = 1 THEN NULL ELSE ISNULL(@OriginalRequestStartTime, NULL) END,
                CASE WHEN @TotalFailoverDuration_Clear = 1 THEN NULL ELSE ISNULL(@TotalFailoverDuration, NULL) END,
                CASE WHEN @RerunFromPromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@RerunFromPromptRunID, NULL) END,
                CASE WHEN @ModelSelection_Clear = 1 THEN NULL ELSE ISNULL(@ModelSelection, NULL) END,
                ISNULL(@Status, 'Pending'),
                ISNULL(@Cancelled, 0),
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                CASE WHEN @ModelPowerRank_Clear = 1 THEN NULL ELSE ISNULL(@ModelPowerRank, NULL) END,
                CASE WHEN @SelectionStrategy_Clear = 1 THEN NULL ELSE ISNULL(@SelectionStrategy, NULL) END,
                ISNULL(@CacheHit, 0),
                CASE WHEN @CacheKey_Clear = 1 THEN NULL ELSE ISNULL(@CacheKey, NULL) END,
                CASE WHEN @JudgeID_Clear = 1 THEN NULL ELSE ISNULL(@JudgeID, NULL) END,
                CASE WHEN @JudgeScore_Clear = 1 THEN NULL ELSE ISNULL(@JudgeScore, NULL) END,
                ISNULL(@WasSelectedResult, 0),
                ISNULL(@StreamingEnabled, 0),
                CASE WHEN @FirstTokenTime_Clear = 1 THEN NULL ELSE ISNULL(@FirstTokenTime, NULL) END,
                CASE WHEN @ErrorDetails_Clear = 1 THEN NULL ELSE ISNULL(@ErrorDetails, NULL) END,
                CASE WHEN @ChildPromptID_Clear = 1 THEN NULL ELSE ISNULL(@ChildPromptID, NULL) END,
                CASE WHEN @QueueTime_Clear = 1 THEN NULL ELSE ISNULL(@QueueTime, NULL) END,
                CASE WHEN @PromptTime_Clear = 1 THEN NULL ELSE ISNULL(@PromptTime, NULL) END,
                CASE WHEN @CompletionTime_Clear = 1 THEN NULL ELSE ISNULL(@CompletionTime, NULL) END,
                CASE WHEN @ModelSpecificResponseDetails_Clear = 1 THEN NULL ELSE ISNULL(@ModelSpecificResponseDetails, NULL) END,
                CASE WHEN @EffortLevel_Clear = 1 THEN NULL ELSE ISNULL(@EffortLevel, NULL) END,
                CASE WHEN @RunName_Clear = 1 THEN NULL ELSE ISNULL(@RunName, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @AssistantPrefill_Clear = 1 THEN NULL ELSE ISNULL(@AssistantPrefill, NULL) END,
                CASE WHEN @TokensCacheRead_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheRead, NULL) END,
                CASE WHEN @TokensCacheWrite_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheWrite, NULL) END,
                CASE WHEN @TokensCacheReadRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheReadRollup, NULL) END,
                CASE WHEN @TokensCacheWriteRollup_Clear = 1 THEN NULL ELSE ISNULL(@TokensCacheWriteRollup, NULL) END,
                CASE WHEN @InputUnitsUsed_Clear = 1 THEN NULL ELSE ISNULL(@InputUnitsUsed, NULL) END,
                CASE WHEN @OutputUnitsUsed_Clear = 1 THEN NULL ELSE ISNULL(@OutputUnitsUsed, NULL) END,
                CASE WHEN @UsageTypeID_Clear = 1 THEN NULL ELSE ISNULL(@UsageTypeID, NULL) END,
                CASE WHEN @ToolCallingMode_Clear = 1 THEN NULL ELSE ISNULL(@ToolCallingMode, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[AIPromptRun] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spCreateConversationDetail]
    @ID uniqueidentifier = NULL,
    @ConversationID uniqueidentifier,
    @ExternalID_Clear bit = 0,
    @ExternalID nvarchar(100) = NULL,
    @Role nvarchar(20) = NULL,
    @Message nvarchar(MAX),
    @Error_Clear bit = 0,
    @Error nvarchar(MAX) = NULL,
    @HiddenToUser bit = NULL,
    @UserRating_Clear bit = 0,
    @UserRating int = NULL,
    @UserFeedback_Clear bit = 0,
    @UserFeedback nvarchar(MAX) = NULL,
    @ReflectionInsights_Clear bit = 0,
    @ReflectionInsights nvarchar(MAX) = NULL,
    @SummaryOfEarlierConversation_Clear bit = 0,
    @SummaryOfEarlierConversation nvarchar(MAX) = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @ArtifactID_Clear bit = 0,
    @ArtifactID uniqueidentifier = NULL,
    @ArtifactVersionID_Clear bit = 0,
    @ArtifactVersionID uniqueidentifier = NULL,
    @CompletionTime_Clear bit = 0,
    @CompletionTime bigint = NULL,
    @IsPinned bit = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @SuggestedResponses_Clear bit = 0,
    @SuggestedResponses nvarchar(MAX) = NULL,
    @TestRunID_Clear bit = 0,
    @TestRunID uniqueidentifier = NULL,
    @ResponseForm_Clear bit = 0,
    @ResponseForm nvarchar(MAX) = NULL,
    @ActionableCommands_Clear bit = 0,
    @ActionableCommands nvarchar(MAX) = NULL,
    @AutomaticCommands_Clear bit = 0,
    @AutomaticCommands nvarchar(MAX) = NULL,
    @OriginalMessageChanged bit = NULL,
    @AgentSessionID_Clear bit = 0,
    @AgentSessionID uniqueidentifier = NULL,
    @TurnEndedAt_Clear bit = 0,
    @TurnEndedAt datetimeoffset = NULL,
    @UtteranceStartMs_Clear bit = 0,
    @UtteranceStartMs int = NULL,
    @UtteranceEndMs_Clear bit = 0,
    @UtteranceEndMs int = NULL,
    @MediaType_Clear bit = 0,
    @MediaType nvarchar(20) = NULL,
    @BranchID_Clear bit = 0,
    @BranchID uniqueidentifier = NULL,
    @ReplacedAt_Clear bit = 0,
    @ReplacedAt datetimeoffset = NULL,
    @SourceTypeID_Clear bit = 0,
    @SourceTypeID uniqueidentifier = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(450) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ConversationDetail]
            (
                [ID],
                [ConversationID],
                [ExternalID],
                [Role],
                [Message],
                [Error],
                [HiddenToUser],
                [UserRating],
                [UserFeedback],
                [ReflectionInsights],
                [SummaryOfEarlierConversation],
                [UserID],
                [ArtifactID],
                [ArtifactVersionID],
                [CompletionTime],
                [IsPinned],
                [ParentID],
                [AgentID],
                [Status],
                [SuggestedResponses],
                [TestRunID],
                [ResponseForm],
                [ActionableCommands],
                [AutomaticCommands],
                [OriginalMessageChanged],
                [AgentSessionID],
                [TurnEndedAt],
                [UtteranceStartMs],
                [UtteranceEndMs],
                [MediaType],
                [BranchID],
                [ReplacedAt],
                [SourceTypeID],
                [SourceEntityID],
                [SourceRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ConversationID,
                CASE WHEN @ExternalID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalID, NULL) END,
                ISNULL(@Role, user_name()),
                @Message,
                CASE WHEN @Error_Clear = 1 THEN NULL ELSE ISNULL(@Error, NULL) END,
                ISNULL(@HiddenToUser, 0),
                CASE WHEN @UserRating_Clear = 1 THEN NULL ELSE ISNULL(@UserRating, NULL) END,
                CASE WHEN @UserFeedback_Clear = 1 THEN NULL ELSE ISNULL(@UserFeedback, NULL) END,
                CASE WHEN @ReflectionInsights_Clear = 1 THEN NULL ELSE ISNULL(@ReflectionInsights, NULL) END,
                CASE WHEN @SummaryOfEarlierConversation_Clear = 1 THEN NULL ELSE ISNULL(@SummaryOfEarlierConversation, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END,
                CASE WHEN @ArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactVersionID, NULL) END,
                CASE WHEN @CompletionTime_Clear = 1 THEN NULL ELSE ISNULL(@CompletionTime, NULL) END,
                ISNULL(@IsPinned, 0),
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                ISNULL(@Status, 'Complete'),
                CASE WHEN @SuggestedResponses_Clear = 1 THEN NULL ELSE ISNULL(@SuggestedResponses, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @ResponseForm_Clear = 1 THEN NULL ELSE ISNULL(@ResponseForm, NULL) END,
                CASE WHEN @ActionableCommands_Clear = 1 THEN NULL ELSE ISNULL(@ActionableCommands, NULL) END,
                CASE WHEN @AutomaticCommands_Clear = 1 THEN NULL ELSE ISNULL(@AutomaticCommands, NULL) END,
                ISNULL(@OriginalMessageChanged, 0),
                CASE WHEN @AgentSessionID_Clear = 1 THEN NULL ELSE ISNULL(@AgentSessionID, NULL) END,
                CASE WHEN @TurnEndedAt_Clear = 1 THEN NULL ELSE ISNULL(@TurnEndedAt, NULL) END,
                CASE WHEN @UtteranceStartMs_Clear = 1 THEN NULL ELSE ISNULL(@UtteranceStartMs, NULL) END,
                CASE WHEN @UtteranceEndMs_Clear = 1 THEN NULL ELSE ISNULL(@UtteranceEndMs, NULL) END,
                CASE WHEN @MediaType_Clear = 1 THEN NULL ELSE ISNULL(@MediaType, NULL) END,
                CASE WHEN @BranchID_Clear = 1 THEN NULL ELSE ISNULL(@BranchID, NULL) END,
                CASE WHEN @ReplacedAt_Clear = 1 THEN NULL ELSE ISNULL(@ReplacedAt, NULL) END,
                CASE WHEN @SourceTypeID_Clear = 1 THEN NULL ELSE ISNULL(@SourceTypeID, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ConversationDetail]
            (
                [ConversationID],
                [ExternalID],
                [Role],
                [Message],
                [Error],
                [HiddenToUser],
                [UserRating],
                [UserFeedback],
                [ReflectionInsights],
                [SummaryOfEarlierConversation],
                [UserID],
                [ArtifactID],
                [ArtifactVersionID],
                [CompletionTime],
                [IsPinned],
                [ParentID],
                [AgentID],
                [Status],
                [SuggestedResponses],
                [TestRunID],
                [ResponseForm],
                [ActionableCommands],
                [AutomaticCommands],
                [OriginalMessageChanged],
                [AgentSessionID],
                [TurnEndedAt],
                [UtteranceStartMs],
                [UtteranceEndMs],
                [MediaType],
                [BranchID],
                [ReplacedAt],
                [SourceTypeID],
                [SourceEntityID],
                [SourceRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ConversationID,
                CASE WHEN @ExternalID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalID, NULL) END,
                ISNULL(@Role, user_name()),
                @Message,
                CASE WHEN @Error_Clear = 1 THEN NULL ELSE ISNULL(@Error, NULL) END,
                ISNULL(@HiddenToUser, 0),
                CASE WHEN @UserRating_Clear = 1 THEN NULL ELSE ISNULL(@UserRating, NULL) END,
                CASE WHEN @UserFeedback_Clear = 1 THEN NULL ELSE ISNULL(@UserFeedback, NULL) END,
                CASE WHEN @ReflectionInsights_Clear = 1 THEN NULL ELSE ISNULL(@ReflectionInsights, NULL) END,
                CASE WHEN @SummaryOfEarlierConversation_Clear = 1 THEN NULL ELSE ISNULL(@SummaryOfEarlierConversation, NULL) END,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @ArtifactID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactID, NULL) END,
                CASE WHEN @ArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@ArtifactVersionID, NULL) END,
                CASE WHEN @CompletionTime_Clear = 1 THEN NULL ELSE ISNULL(@CompletionTime, NULL) END,
                ISNULL(@IsPinned, 0),
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                ISNULL(@Status, 'Complete'),
                CASE WHEN @SuggestedResponses_Clear = 1 THEN NULL ELSE ISNULL(@SuggestedResponses, NULL) END,
                CASE WHEN @TestRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestRunID, NULL) END,
                CASE WHEN @ResponseForm_Clear = 1 THEN NULL ELSE ISNULL(@ResponseForm, NULL) END,
                CASE WHEN @ActionableCommands_Clear = 1 THEN NULL ELSE ISNULL(@ActionableCommands, NULL) END,
                CASE WHEN @AutomaticCommands_Clear = 1 THEN NULL ELSE ISNULL(@AutomaticCommands, NULL) END,
                ISNULL(@OriginalMessageChanged, 0),
                CASE WHEN @AgentSessionID_Clear = 1 THEN NULL ELSE ISNULL(@AgentSessionID, NULL) END,
                CASE WHEN @TurnEndedAt_Clear = 1 THEN NULL ELSE ISNULL(@TurnEndedAt, NULL) END,
                CASE WHEN @UtteranceStartMs_Clear = 1 THEN NULL ELSE ISNULL(@UtteranceStartMs, NULL) END,
                CASE WHEN @UtteranceEndMs_Clear = 1 THEN NULL ELSE ISNULL(@UtteranceEndMs, NULL) END,
                CASE WHEN @MediaType_Clear = 1 THEN NULL ELSE ISNULL(@MediaType, NULL) END,
                CASE WHEN @BranchID_Clear = 1 THEN NULL ELSE ISNULL(@BranchID, NULL) END,
                CASE WHEN @ReplacedAt_Clear = 1 THEN NULL ELSE ISNULL(@ReplacedAt, NULL) END,
                CASE WHEN @SourceTypeID_Clear = 1 THEN NULL ELSE ISNULL(@SourceTypeID, NULL) END,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwConversationDetails] WHERE [ID] = @__mj_InsertedID
END
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spCreateConversation]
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
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwConversations] WHERE [ID] = @__mj_InsertedID
END
GO
