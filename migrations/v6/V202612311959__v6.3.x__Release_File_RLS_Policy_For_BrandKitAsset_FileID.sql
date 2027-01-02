-- =============================================================================
-- Release the File security policy that blocks the next migration
-- =============================================================================
--
-- V202612312000 makes BrandKitAsset.FileID nullable. On a database that already has
-- native Row-Level Security applied, that fails with error 4922: the read policy on
-- File is compiled into SCHEMABINDING functions that read BrandKitAsset.FileID, and
-- SQL Server refuses to alter a column that such a function depends on. A new
-- database has no compiled policies yet, so it is not affected.
--
-- This drops the policy and functions that depend on the column, and nothing else.
-- `mj migrate` compiles them again after the last migration. Until then, MJAPI's own
-- checks still apply to File, and a new MJAPI process refuses to start.
--
-- This file sorts before V202612312000 on purpose. A database that already has that
-- migration applies this one late; its column is already nullable, so nothing is
-- dropped.
--
-- The objects are looked up instead of named, because the policy compiler numbers the
-- functions and an install can change the filter they come from.
-- =============================================================================

DECLARE @assetTable INT = OBJECT_ID(N'[${flyway:defaultSchema}].[BrandKitAsset]');
DECLARE @dependents TABLE ([ObjectID] INT NOT NULL PRIMARY KEY, [Depth] INT NOT NULL);
DECLARE @dropSql NVARCHAR(MAX);

-- Depth 1 reads the column directly. Each further level is schema-bound to the one before.
WITH [Chain] AS (
    SELECT d.[referencing_id] AS [ObjectID], 1 AS [Depth]
    FROM sys.sql_expression_dependencies d
    WHERE d.[referenced_id] = @assetTable
      AND d.[referenced_minor_id] = COLUMNPROPERTY(@assetTable, N'FileID', 'ColumnId')
      AND d.[is_schema_bound_reference] = 1
      AND COLUMNPROPERTY(@assetTable, N'FileID', 'AllowsNull') = 0
    UNION ALL
    SELECT d.[referencing_id], c.[Depth] + 1
    FROM [Chain] c
    INNER JOIN sys.sql_expression_dependencies d
        ON d.[referenced_id] = c.[ObjectID]
       AND d.[referencing_id] <> c.[ObjectID]
       AND d.[is_schema_bound_reference] = 1
)
INSERT INTO @dependents ([ObjectID], [Depth])
SELECT c.[ObjectID], MAX(c.[Depth])
FROM [Chain] c
INNER JOIN sys.objects o ON o.[object_id] = c.[ObjectID]
WHERE o.[schema_id] = SCHEMA_ID(N'${flyway:defaultSchema}')
  AND (
        (o.[type] = 'SP' AND LEFT(o.[name], 7) = N'sp_rls_')
     OR (o.[type] IN ('FN', 'IF', 'TF') AND LEFT(o.[name], 7) = N'fn_rls_')
  )
GROUP BY c.[ObjectID];

-- Deepest first, so each object is dropped before the ones it depends on.
SELECT @dropSql = STRING_AGG(
    CAST(
        CASE o.[type] WHEN 'SP' THEN N'DROP SECURITY POLICY ' ELSE N'DROP FUNCTION ' END
        + QUOTENAME(SCHEMA_NAME(o.[schema_id])) + N'.' + QUOTENAME(o.[name]) + N';'
    AS NVARCHAR(MAX)), CHAR(10)
) WITHIN GROUP (ORDER BY d.[Depth] DESC, o.[name])
FROM @dependents d
INNER JOIN sys.objects o ON o.[object_id] = d.[ObjectID];

IF @dropSql IS NOT NULL
    EXEC sys.sp_executesql @dropSql;
GO
