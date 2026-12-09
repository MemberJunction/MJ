-- =============================================================================
-- Fix SQL Server STRING_AGG 8,000-byte Overflow (Msg 9829) in UEP Sync Triggers
-- =============================================================================
-- Root cause:
--   V202612082100 created 5 UserEffectivePrincipal synchronization triggers using
--   `STRING_AGG(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"', N',')`. Because
--   the input expression is NVARCHAR(38) (non-MAX), SQL Server caps the
--   aggregated result at 8,000 bytes and throws Msg 9829 ("STRING_AGG aggregation
--   result exceeded the limit of 8000 bytes") whenever >= 103 distinct users are
--   affected by a single DML statement.
--
-- Fix:
--   Cast the STRING_AGG input expression to NVARCHAR(MAX) in all 5 triggers
--   while preserving WITH EXECUTE AS N'mj_rls_trigger_exec' and exact sync logic.
-- =============================================================================

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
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
        SELECT STRING_AGG(CAST(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"' AS NVARCHAR(MAX)), N',')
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
        SELECT STRING_AGG(CAST(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"' AS NVARCHAR(MAX)), N',')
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
        SELECT STRING_AGG(CAST(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"' AS NVARCHAR(MAX)), N',')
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
        SELECT STRING_AGG(CAST(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"' AS NVARCHAR(MAX)), N',')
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
        SELECT STRING_AGG(CAST(N'"' + CONVERT(NVARCHAR(36), [UserID]) + N'"' AS NVARCHAR(MAX)), N',')
        FROM @Affected
    ) + N']';

    EXEC [${flyway:defaultSchema}].[spRefreshUserEffectivePrincipals] @AffectedUserIDsJSON = @Json, @FullRebuild = 0;
END;
GO
