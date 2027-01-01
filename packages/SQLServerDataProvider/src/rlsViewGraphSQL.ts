/**
 * SQL Server live-catalog queries for the RLS view dependency and policy graph.
 *
 * Uses `sys.dm_sql_referenced_entities` per view/inline-TVF inside a `TRY/CATCH` cursor rather
 * than `sys.sql_expression_dependencies`, so runtime logins holding only schema-level
 * `VIEW DEFINITION` (the MJ installer's default grant) can build the graph without needing
 * database-level `VIEW DEFINITION` or `SELECT` on `sys.sql_expression_dependencies`.
 *
 * Any view whose dependencies raise a binding error in `dm_sql_referenced_entities` is recorded
 * with `IsUnresolvable = 1` instead of failing the batch.
 */

/**
 * Returns a single-result-set query producing the cheap catalog stamp for SQL Server:
 * view/TVF count, max `modify_date`, and enabled security policy count + max `modify_date`.
 */
export function BuildSQLServerRLSCatalogStampSQL(): string {
    return `
SELECT
    CONCAT(
        'v:', COUNT(DISTINCT CASE WHEN o.type IN ('V', 'IF') AND o.name NOT LIKE N'fn[_]rls[_]%' THEN o.object_id END),
        '|vm:', COALESCE(CONVERT(NVARCHAR(30), MAX(CASE WHEN o.type IN ('V', 'IF') AND o.name NOT LIKE N'fn[_]rls[_]%' THEN o.modify_date END), 126), N'none'),
        '|p:', (SELECT COUNT(*) FROM sys.security_policies WHERE is_enabled = 1),
        '|pm:', COALESCE((SELECT CONVERT(NVARCHAR(30), MAX(modify_date), 126) FROM sys.security_policies WHERE is_enabled = 1), N'none')
    ) AS CatalogStamp
FROM sys.objects o
INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE o.type IN ('V', 'IF')
  AND s.name NOT IN (N'sys', N'INFORMATION_SCHEMA');`;
}

/**
 * Returns a single-pass T-SQL batch that collects all visible views/inline-TVFs, their direct
 * references via `sys.dm_sql_referenced_entities`, active security policies, definition flags
 * (`@mj-rls-rule-hash`, session/volatile functions), and the catalog stamp, encoded as one JSON
 * payload row (`GraphJson`) so `ExecuteSQL` reads everything in one round trip.
 */
export function BuildSQLServerRLSViewGraphSQL(): string {
    return `
SET NOCOUNT ON;

DECLARE @objs TABLE (
    ObjectId INT NOT NULL PRIMARY KEY,
    SchemaName SYSNAME NOT NULL,
    ObjName SYSNAME NOT NULL,
    ObjType CHAR(2) NOT NULL
);

INSERT INTO @objs (ObjectId, SchemaName, ObjName, ObjType)
SELECT o.object_id, s.name, o.name, o.type
FROM sys.objects o
INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE o.type IN ('V', 'IF')
  AND o.name NOT LIKE N'fn[_]rls[_]%'
  AND s.name NOT IN (N'sys', N'INFORMATION_SCHEMA');

DECLARE @edges TABLE (
    SrcSchema SYSNAME NOT NULL,
    SrcObject SYSNAME NOT NULL,
    SrcType CHAR(2) NOT NULL,
    RefServer SYSNAME NULL,
    RefDatabase SYSNAME NULL,
    RefSchema SYSNAME NULL,
    RefObject SYSNAME NULL,
    RefType CHAR(2) NULL,
    IsUnresolvable BIT NOT NULL
);

DECLARE @s SYSNAME, @n SYSNAME, @t CHAR(2), @full NVARCHAR(520);
DECLARE cur CURSOR LOCAL FAST_FORWARD FOR
    SELECT SchemaName, ObjName, ObjType FROM @objs;
OPEN cur;
FETCH NEXT FROM cur INTO @s, @n, @t;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @full = QUOTENAME(@s) + N'.' + QUOTENAME(@n);
    BEGIN TRY
        INSERT INTO @edges (SrcSchema, SrcObject, SrcType, RefServer, RefDatabase, RefSchema, RefObject, RefType, IsUnresolvable)
        SELECT DISTINCT
            @s,
            @n,
            @t,
            r.referenced_server_name,
            r.referenced_database_name,
            COALESCE(rs.name, r.referenced_schema_name, @s),
            COALESCE(ro.name, r.referenced_entity_name),
            RTRIM(ro.type),
            CASE WHEN r.referenced_id IS NULL OR ro.object_id IS NULL THEN 1 ELSE 0 END
        FROM sys.dm_sql_referenced_entities(@full, N'OBJECT') r
        LEFT JOIN sys.objects ro ON ro.object_id = r.referenced_id
        LEFT JOIN sys.schemas rs ON rs.schema_id = ro.schema_id
        WHERE r.referenced_minor_id = 0
          AND r.referenced_class = 1;

        IF @@ROWCOUNT = 0
        BEGIN
            INSERT INTO @edges (SrcSchema, SrcObject, SrcType, IsUnresolvable)
            VALUES (@s, @n, @t, 0);
        END;
    END TRY
    BEGIN CATCH
        INSERT INTO @edges (SrcSchema, SrcObject, SrcType, IsUnresolvable)
        VALUES (@s, @n, @t, 1);
    END CATCH;
    FETCH NEXT FROM cur INTO @s, @n, @t;
END;
CLOSE cur;
DEALLOCATE cur;

DECLARE @stamp NVARCHAR(200) = (
    SELECT CONCAT(
        'v:', COUNT(DISTINCT CASE WHEN o.type IN ('V', 'IF') AND o.name NOT LIKE N'fn[_]rls[_]%' THEN o.object_id END),
        '|vm:', COALESCE(CONVERT(NVARCHAR(30), MAX(CASE WHEN o.type IN ('V', 'IF') AND o.name NOT LIKE N'fn[_]rls[_]%' THEN o.modify_date END), 126), N'none'),
        '|p:', (SELECT COUNT(*) FROM sys.security_policies WHERE is_enabled = 1),
        '|pm:', COALESCE((SELECT CONVERT(NVARCHAR(30), MAX(modify_date), 126) FROM sys.security_policies WHERE is_enabled = 1), N'none')
    )
    FROM sys.objects o
    INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
    WHERE o.type IN ('V', 'IF')
      AND s.name NOT IN (N'sys', N'INFORMATION_SCHEMA')
);

SELECT
    @stamp AS CatalogStamp,
    COALESCE((
        SELECT SrcSchema, SrcObject, RTRIM(SrcType) AS SrcType, RefServer, RefDatabase, RefSchema, RefObject, RefType, IsUnresolvable
        FROM @edges
        FOR JSON PATH
    ), N'[]') AS EdgesJson,
    COALESCE((
        SELECT DISTINCT
            s.name AS TableSchema,
            t.name AS TableName,
            sp.name AS PolicyName,
            CASE WHEN sp.name LIKE N'sp[_]rls[_]%' THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS IsMJPolicy
        FROM sys.security_policies sp
        INNER JOIN sys.security_predicates pred ON pred.object_id = sp.object_id
        INNER JOIN sys.objects t ON t.object_id = pred.target_object_id
        INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE sp.is_enabled = 1
        FOR JSON PATH
    ), N'[]') AS PoliciesJson,
    COALESCE((
        SELECT
            o.SchemaName,
            o.ObjName AS ObjectName,
            CASE WHEN OBJECT_DEFINITION(o.ObjectId) LIKE N'%@mj-rls-rule-hash%' THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS IsRLSWrapper,
            CASE WHEN REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%session_context(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%current_setting(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%is_member(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%pg_has_role(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%getdate(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%getutcdate(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysutcdatetime(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysdatetimeoffset(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysdatetime(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%context_info(%'
                   OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%now(%'
                   OR LOWER(OBJECT_DEFINITION(o.ObjectId)) LIKE N'%current_timestamp%'
                   OR LOWER(OBJECT_DEFINITION(o.ObjectId)) LIKE N'%current_date%'
                 THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS HasSessionOrVolatileFn,
            CASE WHEN OBJECT_DEFINITION(o.ObjectId) IS NULL THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END AS IsUnresolvable
        FROM @objs o
        WHERE OBJECT_DEFINITION(o.ObjectId) IS NULL
           OR OBJECT_DEFINITION(o.ObjectId) LIKE N'%@mj-rls-rule-hash%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%session_context(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%current_setting(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%is_member(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%pg_has_role(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%getdate(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%getutcdate(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysutcdatetime(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysdatetimeoffset(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%sysdatetime(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%context_info(%'
           OR REPLACE(REPLACE(REPLACE(REPLACE(LOWER(OBJECT_DEFINITION(o.ObjectId)), N' ', N''), CHAR(9), N''), CHAR(10), N''), CHAR(13), N'') LIKE N'%now(%'
           OR LOWER(OBJECT_DEFINITION(o.ObjectId)) LIKE N'%current_timestamp%'
           OR LOWER(OBJECT_DEFINITION(o.ObjectId)) LIKE N'%current_date%'
        FOR JSON PATH
    ), N'[]') AS AnnotationsJson,
    COALESCE((
        SELECT s.name AS SchemaName
        FROM sys.schemas s
        WHERE ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION'), 0) = 1
           OR ISNULL(HAS_PERMS_BY_NAME(QUOTENAME(s.name), N'SCHEMA', N'VIEW DEFINITION'), 0) = 1
        FOR JSON PATH
    ), N'[]') AS ReadableSchemasJson,
    COALESCE((
        SELECT s.name AS SchemaName
        FROM sys.schemas s
        WHERE s.name NOT IN (N'sys', N'INFORMATION_SCHEMA', N'guest')
          AND s.schema_id NOT BETWEEN 16384 AND 16393
          AND ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION'), 0) = 0
          AND ISNULL(HAS_PERMS_BY_NAME(QUOTENAME(s.name), N'SCHEMA', N'VIEW DEFINITION'), 0) = 0
        FOR JSON PATH
    ), N'[]') AS UnreadablePolicySchemasJson;`;
}
