/**
 * The SQL Server statement that adds, replaces or drops a declared computed column and refreshes
 * every view that reads the table, all or nothing (declared columns design §4). It finds the views
 * itself when it runs, because CodeGen logs it as a migration for databases that have other views.
 */
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    AlterStatements, COLUMN_CHANGE_LOCK_WAIT_MS, TABLE_IN_USE_REASON,
    type ColumnChange, type ColumnTarget, type ExpressionToStore, type ViewName,
} from '../../declared-columns/computed-columns';
import { SQLLiteral } from '../../declared-columns/field-update-sql';

const dialect = new SQLServerDialect();

const literal = (text: string): string => SQLLiteral(text, dialect);

/**
 * A literal with its line breaks written as `NCHAR`: author-written SQL may hold a line with only
 * `GO`, which every migration runner takes for the end of the batch, even inside a string.
 */
function singleLineLiteral(text: string): string {
    const parts = text.split(/(\r|\n)/).filter(part => part !== '')
        .map(part => part === '\r' ? 'NCHAR(13)' : part === '\n' ? 'NCHAR(10)' : literal(part));
    // Without the cast, joining several short literals cuts the result at 4000 characters.
    return `CAST(N'' AS nvarchar(max)) + ${parts.join(' + ')}`;
}

/** Sets `@tableId` and `@columnId`, both NULL when the object is not there. */
const targetSQL = (target: ColumnTarget): string =>
    `DECLARE @tableId int = OBJECT_ID(${literal(dialect.QuoteSchema(target.Schema, target.Table))}, N'U');
DECLARE @columnId int = COLUMNPROPERTY(@tableId, ${literal(target.Column)}, 'ColumnId');`;

/**
 * Everything except ordinary views that depends on the column, one `Description` per row. SQL Server
 * drops a grant with its column and says nothing, and names none of the others in the error a
 * `CATCH` block sees.
 */
const BLOCKERS_SQL = `SELECT CASE WHEN i.is_unique_constraint = 1 THEN N'constraint ' ELSE N'index ' END + QUOTENAME(i.name) AS Description
    FROM sys.index_columns ic JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id
    WHERE ic.object_id = @tableId AND ic.column_id = @columnId
    UNION ALL
    SELECT N'statistics ' + QUOTENAME(s.name)
    FROM sys.stats_columns sc JOIN sys.stats s ON s.object_id = sc.object_id AND s.stats_id = sc.stats_id
    WHERE sc.object_id = @tableId AND sc.column_id = @columnId AND s.user_created = 1
    UNION ALL
    SELECT N'full-text index' FROM sys.fulltext_index_columns WHERE object_id = @tableId AND column_id = @columnId
    UNION ALL
    SELECT N'constraint ' + QUOTENAME(OBJECT_NAME(constraint_object_id)) FROM sys.foreign_key_columns
    WHERE (parent_object_id = @tableId AND parent_column_id = @columnId) OR (referenced_object_id = @tableId AND referenced_column_id = @columnId)
    UNION ALL
    SELECT LOWER(REPLACE(o.type_desc, N'_', N' ')) COLLATE DATABASE_DEFAULT + N' ' + QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name)
    FROM sys.sql_expression_dependencies d JOIN sys.objects o ON o.object_id = d.referencing_id
    WHERE d.referencing_class = 1 AND d.referenced_class = 1 AND d.referenced_id = @tableId AND d.referenced_minor_id = @columnId
    UNION ALL
    SELECT LOWER(p.state_desc + N' ' + p.permission_name) COLLATE DATABASE_DEFAULT + N' on the column for ' + QUOTENAME(USER_NAME(p.grantee_principal_id))
    FROM sys.database_permissions p WHERE p.class = 1 AND p.major_id = @tableId AND p.minor_id = @columnId`;

/**
 * Fills `@reads` with who reads what in the whole database, then `@nodes` with the table and
 * everything that reads it by any path. Synonyms and inline functions are followed too: a view over
 * one goes stale the same way. Reading the catalog once is far quicker than once per object. Every
 * pass adds at least one object or is the last, so a cycle ends.
 */
const COLLECT_READERS_SQL = `INSERT @reads (ReaderID, SourceID)
    SELECT d.referencing_id, d.referenced_id
    FROM sys.sql_expression_dependencies d JOIN sys.objects o ON o.object_id = d.referencing_id AND o.type IN ('V', 'IF')
    WHERE d.referencing_class = 1 AND d.referenced_class = 1 AND d.referenced_id <> d.referencing_id
    UNION
    SELECT s.object_id, OBJECT_ID(s.base_object_name) FROM sys.synonyms s
    WHERE OBJECT_ID(s.base_object_name) IS NOT NULL AND PARSENAME(s.base_object_name, 4) IS NULL
      AND ISNULL(PARSENAME(s.base_object_name, 3), DB_NAME()) = DB_NAME();
    INSERT @nodes (ID, Name, Refreshable, Done) VALUES (@tableId, N'', 0, 1);
    SET @added = 1;
    WHILE @added > 0
    BEGIN
        INSERT @nodes (ID, Name, Refreshable, Done)
        SELECT o.object_id, QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name),
               CASE WHEN m.is_schema_bound = 0 THEN 1 ELSE 0 END, 0
        FROM sys.objects o LEFT JOIN sys.sql_modules m ON m.object_id = o.object_id
        WHERE o.object_id IN (SELECT r.ReaderID FROM @reads r JOIN @nodes n ON n.ID = r.SourceID) AND o.object_id NOT IN (SELECT ID FROM @nodes);
        SET @added = @@ROWCOUNT;
    END;`;

const NODE_TABLES_SQL = `DECLARE @added int;
DECLARE @nodes TABLE (ID int NOT NULL PRIMARY KEY, Name nvarchar(520) NOT NULL, Refreshable bit NOT NULL, Done bit NOT NULL);
DECLARE @reads TABLE (ReaderID int NOT NULL, SourceID int NOT NULL, PRIMARY KEY (ReaderID, SourceID));`;

/** Refreshes each reader once everything it reads is done. Objects that read each other never are. */
const REFRESH_READERS_SQL = `WHILE EXISTS (SELECT 1 FROM @nodes WHERE Done = 0)
    BEGIN
        SET @nodeId = NULL;
        SELECT TOP (1) @nodeId = n.ID, @current = n.Name, @refreshable = n.Refreshable
        FROM @nodes n
        WHERE n.Done = 0 AND NOT EXISTS (SELECT 1 FROM @reads r JOIN @nodes s ON s.ID = r.SourceID WHERE r.ReaderID = n.ID AND s.Done = 0)
        ORDER BY n.Name;
        IF @nodeId IS NULL
        BEGIN
            SELECT TOP (1) @current = Name FROM @nodes WHERE Done = 0 ORDER BY Name;
            THROW 51000, N'It reads itself through other views.', 1;
        END;
        IF @refreshable = 1 EXEC sys.sp_refreshsqlmodule @name = @current;
        UPDATE @nodes SET Done = 1 WHERE ID = @nodeId;
        SET @current = NULL;
    END;`;

/** Refuses a drop that would fail, or lose something, before anything is changed. */
const REFUSE_DROP_SQL = `IF ISNULL(COLUMNPROPERTY(@tableId, COL_NAME(@tableId, @columnId), 'IsComputed'), 0) = 0
        THROW 51000, N'The table has no computed column of that name.', 1;
    SELECT TOP (1) @blocker = b.Description FROM (
    ${BLOCKERS_SQL}
    ) b ORDER BY b.Description;
    IF @blocker IS NOT NULL
    BEGIN
        SET @message = REPLACE(@blocker, N'%', N'%%') + N' depends on it. Drop that first, and create it again afterwards.';
        THROW 51000, @message, 1;
    END;`;

const DESCRIPTIONS_TABLE_SQL = `DECLARE @properties TABLE (Position int IDENTITY PRIMARY KEY, Name sysname NOT NULL, Value sql_variant NULL);
DECLARE @position int, @property sysname, @value sql_variant;`;

/** Dropping a column drops its extended properties, `MS_Description` among them. */
const SAVE_DESCRIPTIONS_SQL = `INSERT @properties (Name, Value)
    SELECT name, value FROM sys.extended_properties WHERE class = 1 AND major_id = @tableId AND minor_id = @columnId;`;

const restoreDescriptionsSQL = (target: ColumnTarget): string => `SET @position = 0;
    WHILE 1 = 1
    BEGIN
        SELECT TOP (1) @position = Position, @property = Name, @value = Value FROM @properties WHERE Position > @position ORDER BY Position;
        IF @@ROWCOUNT = 0 BREAK;
        EXEC sys.sp_addextendedproperty @name = @property, @value = @value, @level0type = N'SCHEMA', @level0name = ${literal(target.Schema)},
            @level1type = N'TABLE', @level1name = ${literal(target.Table)}, @level2type = N'COLUMN', @level2name = ${literal(target.Column)};
    END;`;

/** Undoes the two session settings of {@link SQLServerColumnChangeSQL}. `SET LOCK_TIMEOUT` takes no variable. */
const RESTORE_SETTINGS_SQL = `IF @abortWasOn = 0 SET XACT_ABORT OFF;
    IF @limitsWait = 1 SET LOCK_TIMEOUT -1;`;

/**
 * One batch for the whole change. The caller may have a transaction open (a migration replay does):
 * the change joins it, and a failure rolls all of it back, as `XACT_ABORT` would. The `ALTER`s run
 * through `sp_executesql` because a batch cannot be compiled against a column it replaces. A column
 * that comes back keeps its description. A lock timeout the session already has is kept.
 */
export function SQLServerColumnChangeSQL(change: ColumnChange): string {
    const alters = AlterStatements(change, 'sqlserver', dialect)
        .map(s => `SET @sql = ${singleLineLiteral(s)};\n    EXEC sys.sp_executesql @sql;`).join('\n    ');
    const replaces = change.Drop === true && change.Add !== undefined;
    const changeSQL = replaces ? `${SAVE_DESCRIPTIONS_SQL}\n    ${alters}\n    ${restoreDescriptionsSQL(change)}` : alters;
    const label = `${dialect.QuoteSchema(change.Schema, change.Table)}.${dialect.QuoteIdentifier(change.Column)}`;
    return `${targetSQL(change)}
DECLARE @sql nvarchar(max), @message nvarchar(max), @current nvarchar(520), @blocker nvarchar(max), @nodeId int, @refreshable bit;
DECLARE @abortWasOn bit = CASE WHEN @@OPTIONS & 16384 = 16384 THEN 1 ELSE 0 END;
DECLARE @limitsWait bit = CASE WHEN @@LOCK_TIMEOUT = -1 THEN 1 ELSE 0 END;
${NODE_TABLES_SQL}${replaces ? `\n${DESCRIPTIONS_TABLE_SQL}` : ''}
SET XACT_ABORT ON;
IF @limitsWait = 1 SET LOCK_TIMEOUT ${COLUMN_CHANGE_LOCK_WAIT_MS};
BEGIN TRY
    BEGIN TRANSACTION;
    ${change.Drop ? `${REFUSE_DROP_SQL}\n    ` : ''}${changeSQL}
    ${COLLECT_READERS_SQL}
    ${REFRESH_READERS_SQL}
    COMMIT TRANSACTION;
    ${RESTORE_SETTINGS_SQL}
END TRY
BEGIN CATCH
    SET @message = N'Computed column ' + ${literal(label)} + N' was not changed. '
        + CASE WHEN ERROR_NUMBER() = 1222 THEN ${literal(TABLE_IN_USE_REASON)} ELSE ISNULL(@current + N' cannot be refreshed: ', N'') + ERROR_MESSAGE() END;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    ${RESTORE_SETTINGS_SQL}
    -- THROW reads % as a format character and takes at most 2048 characters.
    SET @message = REPLACE(LEFT(@message, 1000), N'%', N'%%');
    THROW 51000, @message, 1;
END CATCH;`;
}

/**
 * A query with one row, `Blocker`: the first thing other than `writtenViews` that depends on the
 * column, or NULL. A view counts when it names the column, also by reading it through one of
 * `writtenViews` or another view, or when it is broken and its refresh would fail. One that only
 * selects `*` does not: a refresh is enough for it.
 */
export function SQLServerColumnBlockerSQL(target: ColumnTarget, writtenViews: readonly ViewName[]): string {
    const written = writtenViews.length > 0
        ? `UPDATE @nodes SET Done = 1 WHERE ID IN (${writtenViews.map(v => `OBJECT_ID(${literal(dialect.QuoteSchema(v.Schema, v.Name))}, N'V')`).join(', ')});`
        : '';
    return `${targetSQL(target)}
DECLARE @blocker nvarchar(max), @current nvarchar(520), @kind nvarchar(10), @nodeId int, @named int;
${NODE_TABLES_SQL}
SELECT TOP (1) @blocker = b.Description FROM (
    ${BLOCKERS_SQL}
) b ORDER BY b.Description;
IF @blocker IS NULL AND @columnId IS NOT NULL
BEGIN
    ${COLLECT_READERS_SQL}
    ${written}
    WHILE @blocker IS NULL AND EXISTS (SELECT 1 FROM @nodes WHERE Done = 0 AND Refreshable = 1)
    BEGIN
        SELECT TOP (1) @nodeId = ID, @current = Name, @kind = CASE OBJECTPROPERTY(ID, 'IsView') WHEN 1 THEN N'view ' ELSE N'function ' END
        FROM @nodes WHERE Done = 0 AND Refreshable = 1 ORDER BY Name;
        SET @named = NULL;
        -- A view that is already broken is reported as incomplete: what it names is unknown.
        BEGIN TRY
            SELECT @named = CASE WHEN MAX(CAST(e.is_incomplete AS int)) = 0 THEN MAX(CASE
                WHEN n.ID IS NOT NULL AND e.is_select_all = 0 AND e.referenced_minor_name = COL_NAME(@tableId, @columnId) THEN 1 ELSE 0 END) END
            FROM sys.dm_sql_referenced_entities(@current, N'OBJECT') e LEFT JOIN @nodes n ON n.ID = e.referenced_id;
        END TRY
        BEGIN CATCH
            SET @named = NULL;
        END CATCH;
        IF @named = 1 SET @blocker = @kind + @current;
        IF @named IS NULL SET @blocker = @kind + @current + N', which is already broken';
        UPDATE @nodes SET Done = 1 WHERE ID = @nodeId;
    END;
END;
SELECT @blocker AS Blocker;`;
}

/**
 * A query with one row, `Expression`: the text SQL Server would store for a computed column, or NULL
 * when it refuses the column. The column is added to an empty copy of the table, `scratch`, that is
 * rolled back. The copy is an ordinary table of the same schema, because a temporary one does not
 * find the database's own types and functions. Run it as one request of its own, never in a
 * transaction: the settings end with the request. CATCH does not see every error (a missing table), so
 * `XACT_ABORT` is what keeps a failure from leaving the transaction open.
 */
export function SQLServerStoredExpressionSQL(expression: ExpressionToStore, scratch: string): string {
    const copy = dialect.QuoteSchema(expression.Schema, scratch);
    const columns = expression.Columns.map(c => dialect.QuoteIdentifier(c)).join(', ');
    return `DECLARE @alter nvarchar(max) = ${singleLineLiteral(`ALTER TABLE ${copy} ADD [__mj_expression] AS (${expression.SQL})`)};
DECLARE @expression nvarchar(max);
SET XACT_ABORT ON;
SET LOCK_TIMEOUT ${COLUMN_CHANGE_LOCK_WAIT_MS};
BEGIN TRY
    BEGIN TRANSACTION;
    SELECT ${columns} INTO ${copy} FROM ${dialect.QuoteSchema(expression.Schema, expression.Table)} WHERE 1 = 0;
    BEGIN TRY
        EXEC sys.sp_executesql @alter;
        SELECT @expression = definition FROM sys.computed_columns WHERE object_id = OBJECT_ID(${literal(copy)});
    END TRY
    BEGIN CATCH
        -- A deadlock or a lock timeout says nothing about the expression.
        IF ERROR_NUMBER() IN (1205, 1222) THROW;
    END CATCH;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
SELECT @expression AS Expression;`;
}
