import type { ColumnChange, ColumnTarget, ExpressionToStore, ViewName } from '../../declared-columns/computed-columns';
import { EntityInfo, EntityFieldInfo, CodeNameFromString, ResolveStartupMode, IsDatestampsOnlyReturnMode } from '@memberjunction/core';
import {
    BuildBoundedConstraintName,
    CodeGenDatabaseProvider,
    CRUDType,
    BaseViewGenerationContext,
    CascadeDeleteContext,
    FullTextSearchResult,
    MaterializedColumnSpec,
    DataSourceResult,
    OmittedTableColumns,
    CodeGenConnection,
} from '../../codeGenDatabaseProvider';
import { SQLServerDialect, DatabasePlatform, SQLDialect } from '@memberjunction/sql-dialect';
import { EscapeSQLString, ordinalCompare, RegisterClass } from '@memberjunction/global';
import { SortBySequenceAndCreatedAt } from '../../../Misc/util';
import { configInfo, dbDatabase, MjCoreSchema } from '../../../Config/config';
import { MSSQLConnection, GetSqlConfig } from '../../../Config/db-connection';
import { logError, logStatus, LogWarning, StartSpinner, SucceedSpinner } from '../../../Misc/status_logging';
import { SQLServerDataProvider, SQLServerProviderConfigData, setupSQLServerClient } from '@memberjunction/sqlserver-dataprovider';
import { UserCache, GetServerPrincipal } from '@memberjunction/generic-database-provider';
import { SQLServerColumnBlockerSQL, SQLServerColumnChangeSQL, SQLServerStoredExpressionSQL } from './computedColumnChange';
import { SQLServerCodeGenConnection } from './SQLServerCodeGenConnection';
import { BuildExcludeSchemasSQLPredicate } from '../../schema-filters';
import { ClassifySQLServerDefaultValue } from './sqlServerDefaultValues';
import { DescribeSQLBatchObject, NormalizeSQLServerRoutineDefinition, SplitSQLServerBatches } from './sqlServerScriptText';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

const ssDialect = new SQLServerDialect();

/**
 * SQL Server implementation of the CodeGen database provider.
 * Generates SQL Server-native DDL for views, stored procedures, triggers, indexes,
 * full-text search, permissions, and other database objects.
 *
 * Registered with `MJGlobal.ClassFactory` against the canonical `'sqlserver'`
 * platform key — `SQLCodeGenBase` resolves this provider via
 * `ClassFactory.CreateInstance(CodeGenDatabaseProvider, configInfo.dbPlatform)`.
 * Downstream packages can subclass and re-register with higher priority to
 * override codegen behavior — same extension hook every other MJ class uses.
 */
@RegisterClass(CodeGenDatabaseProvider, 'sqlserver')
export class SQLServerCodeGenProvider extends CodeGenDatabaseProvider {
    /** Widest key SQL Server accepts for a nonclustered index without failing later writes. */
    private static readonly MAX_NONCLUSTERED_INDEX_KEY_BYTES = 1700;
    /** SQL Server sysname identifier maximum character length. */
    private static readonly MAX_IDENTIFIER_LENGTH = 128; // SQL Server sysname identifier limit
    /** Default SQL Server collation matching MJ's baseline and migration-string-collation standard (MJ#6111). */
    private static readonly DEFAULT_STRING_COLLATION = 'SQL_Latin1_General_CP1_CI_AS';
    /** Safe SQL Server expression extracting `mj.user_id` as UNIQUEIDENTIFIER (NULL when unset/invalid). */
    private static readonly SESSION_USER_EXPRESSION =
        `TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(36), SESSION_CONTEXT(N'mj.user_id')), N''))`;

    /** @inheritdoc */
    public override get SessionUserExpression(): string {
        return SQLServerCodeGenProvider.SESSION_USER_EXPRESSION;
    }

    /** @inheritdoc */
    public override get UserAuditColumnType(): string {
        return 'UNIQUEIDENTIFIER';
    }

    /** @inheritdoc */
    public override IsSessionUserDefaultEquivalent(actualDefault: string | null | undefined): boolean {
        if (!actualDefault) return false;
        const normalized = actualDefault.toLowerCase().replace(/\s+/g, '');
        return (
            normalized.includes("session_context(n'mj.user_id')") &&
            (normalized.includes('try_convert') || normalized.includes('try_cast')) &&
            normalized.includes('uniqueidentifier') &&
            normalized.includes('nullif')
        );
    }

    /** @inheritdoc */
    public override AddUserAuditColumnSQL(schema: string, tableName: string, columnName: string, nullable: boolean): string {
        const nullClause = nullable ? 'NULL' : 'NOT NULL';
        const dfName = BuildBoundedConstraintName(
            `DF_${schema}`,
            tableName,
            columnName,
            SQLServerCodeGenProvider.MAX_IDENTIFIER_LENGTH
        );
        return `ALTER TABLE [${schema}].[${tableName}] ADD [${columnName}] UNIQUEIDENTIFIER ${nullClause} CONSTRAINT [${dfName}] DEFAULT (${this.SessionUserExpression})`;
    }

    /** @inheritdoc */
    public override AddUserAuditForeignKeySQL(schema: string, tableName: string, columnName: string, mjCoreSchema: string): string {
        const fkName = BuildBoundedConstraintName(
            'FK',
            tableName,
            columnName,
            SQLServerCodeGenProvider.MAX_IDENTIFIER_LENGTH
        );
        return `ALTER TABLE [${schema}].[${tableName}] ADD CONSTRAINT [${fkName}] FOREIGN KEY ([${columnName}]) REFERENCES [${mjCoreSchema}].[User]([ID]) ON DELETE NO ACTION`;
    }

    /** @inheritdoc */
    public override TableHasRowsSQL(schema: string, tableName: string): string {
        return `SELECT TOP 1 1 AS HasRow FROM [${schema}].[${tableName}]`;
    }

    /** @inheritdoc */
    public override ColumnHasNullValuesSQL(schema: string, tableName: string, columnName: string): string {
        return `SELECT TOP 1 1 AS HasNull FROM [${schema}].[${tableName}] WHERE [${columnName}] IS NULL`;
    }

    /** @inheritdoc */
    public override GetUserAuditForeignKeysSQL(
        entities: ReadonlyArray<{ SchemaName: string; BaseTable: string }>,
        mjCoreSchema: string
    ): string {
        const tableFilter = entities
            .map(e => `(s.name = '${EscapeSQLString(e.SchemaName)}' AND t.name = '${EscapeSQLString(e.BaseTable)}')`)
            .join(' OR ');
        const escapedCore = EscapeSQLString(mjCoreSchema);
        return `SELECT s.name AS [TABLE_SCHEMA], t.name AS [TABLE_NAME], pc.name AS [COLUMN_NAME]
FROM sys.foreign_keys fk
INNER JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
INNER JOIN sys.tables t ON t.object_id = fkc.parent_object_id
INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
INNER JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
INNER JOIN sys.tables rt ON rt.object_id = fkc.referenced_object_id
INNER JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
INNER JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE (${tableFilter})
  AND pc.name IN ('${EntityInfo.CreatedByUserIDFieldName}', '${EntityInfo.UpdatedByUserIDFieldName}')
  AND rs.name = '${escapedCore}'
  AND rt.name = 'User'
  AND rc.name = 'ID'`;
    }

    /** @inheritdoc */
    get Dialect(): SQLDialect {
        return ssDialect;
    }

    /** @inheritdoc */
    get PlatformKey(): DatabasePlatform {
        return 'sqlserver';
    }

    public override get ComparesViewText(): boolean {
        return true;
    }

    /**
     * SQL Server implementation of {@link CodeGenDatabaseProvider.SetupDataSource}.
     *
     * Opens (or reuses) the module-cached mssql pool via `MSSQLConnection()`,
     * wires up the SQL Server metadata provider, builds the dialect-aware
     * connection, and resolves the audit user via `UserCache.Refresh()` —
     * the canonical pattern that has lived in `runCodeGen.setupSQLServerDataSource()`
     * since the multi-provider work started. It now sits behind the
     * `CodeGenDatabaseProvider` factory so adding a third platform doesn't
     * mean touching the orchestrator.
     */
    async SetupDataSource(): Promise<DataSourceResult> {
        StartSpinner('Initializing database connection...');
        const pool = await MSSQLConnection();
        const config = new SQLServerProviderConfigData(pool, MjCoreSchema());
        // CodeGen is a short-lived process ⇒ 'task' entry-point default: skip engine
        // pre-warm; MJ_STARTUP_MODE or mj.config.cjs startup.mode can override
        const startupMode = ResolveStartupMode({ configValue: configInfo.startup?.mode, defaultMode: 'task' });
        const provider: SQLServerDataProvider = await setupSQLServerClient(config, { mode: startupMode.mode });
        const conn = new SQLServerCodeGenConnection(pool);

        // `getSqlConfig()` returns the config that was built lazily by
        // MSSQLConnection() above. The non-null assertion is safe because the
        // call to MSSQLConnection on the line above is what guarantees the
        // accessor has a value to return.
        const cfg = GetSqlConfig()!;
        let connectionInfo = cfg.server;
        if (cfg.port) connectionInfo += ':' + cfg.port;
        if (cfg.options?.instanceName) connectionInfo += '\\' + cfg.options.instanceName;
        connectionInfo += '/' + cfg.database;

        await UserCache.Instance.Refresh(provider);
        const currentUser = GetServerPrincipal();
        if (!currentUser) {
            throw new Error('No active system user or Owner found in SQL Server; CodeGen needs one to run as.');
        }

        SucceedSpinner('SQL Server connection initialized: ' + connectionInfo);
        return { provider, connection: conn, currentUser, connectionInfo };
    }

    // ─── DROP GUARDS ─────────────────────────────────────────────────────

    /**
     * Generates SQL Server-style conditional DROP guards using the `IF OBJECT_ID(...) IS NOT NULL`
     * pattern. Maps each object type to its SQL Server type code: `'V'` for views, `'P'` for
     * procedures, `'IF'` for inline table-valued functions, and `'TR'` for triggers.
     * Each guard is terminated with a `GO` batch separator.
     */
    generateDropGuard(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION' | 'TRIGGER', schema: string, name: string): string {
        switch (objectType) {
            case 'VIEW':
                return `IF OBJECT_ID('[${schema}].[${name}]', 'V') IS NOT NULL\n    DROP VIEW [${schema}].[${name}];\nGO`;
            case 'PROCEDURE':
                return `IF OBJECT_ID('[${schema}].[${name}]', 'P') IS NOT NULL\n    DROP PROCEDURE [${schema}].[${name}];\nGO`;
            case 'FUNCTION':
                return `IF OBJECT_ID('[${schema}].[${name}]', 'IF') IS NOT NULL\n    DROP FUNCTION [${schema}].[${name}];\nGO`;
            case 'TRIGGER':
                return `IF OBJECT_ID('[${schema}].[${name}]', 'TR') IS NOT NULL\n    DROP TRIGGER [${schema}].[${name}];\nGO`;
            default:
                return `-- Unknown object type: ${objectType}`;
        }
    }

    // ─── DECLARED COMPUTED COLUMNS ───────────────────────────────────────

    override ComputedColumnChangeSQL(change: ColumnChange): string {
        return SQLServerColumnChangeSQL(change);
    }

    override ComputedColumnBlockerSQL(target: ColumnTarget, writtenViews: readonly ViewName[]): string {
        return SQLServerColumnBlockerSQL(target, writtenViews);
    }

    override async StoredExpression(pool: CodeGenConnection, expression: ExpressionToStore): Promise<string | null> {
        const { recordset } = await pool.query(SQLServerStoredExpressionSQL(expression, `__mj_expression_${randomUUID()}`));
        const stored = recordset[0].Expression;
        return typeof stored === 'string' ? stored : null;
    }

    // ─── BASE VIEWS ──────────────────────────────────────────────────────

    /**
     * Generates a SQL Server `CREATE VIEW` statement for an entity's base view. The view
     * selects all columns from the base table plus any related, parent, and root ID fields
     * supplied by the orchestrator context. For entities with soft-delete enabled, appends
     * a `WHERE ... IS NULL` clause filtering out soft-deleted rows. Includes the conditional
     * DROP guard and a descriptive comment header.
     */
    generateBaseView(context: BaseViewGenerationContext): string {
        const entity = context.entity;
        const viewName = entity.GeneratedViewName;
        const alias = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const whereClause = this.buildSoftDeleteWhereClause(entity, alias, Boolean(context.parentJoins));
        // `alias.*` unless the view leaves out a column of the base table, in which case the others
        // are enumerated instead. See baseTableSelectList / OmittedTableColumns.
        const baseTableSelect = this.baseTableSelectList(
            entity,
            alias,
            OmittedTableColumns(context, configInfo?.baseViewExcludedFields ?? []),
            context.extraBaseTableColumns
        );

        // Declared SQL can parse and still be rejected. CREATE OR ALTER keeps the previous view, its
        // columns and its permissions when that happens. The GO makes it first in its batch.
        const createStatement = context.EmbedsDeclaredSQL
            ? `GO

CREATE OR ALTER VIEW [${entity.SchemaName}].[${viewName}]`
            : `IF OBJECT_ID('[${entity.SchemaName}].[${viewName}]', 'V') IS NOT NULL
    DROP VIEW [${entity.SchemaName}].[${viewName}];
GO

CREATE VIEW [${entity.SchemaName}].[${viewName}]`;

        return `
------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      ${entity.Name}
-----               SCHEMA:      ${entity.SchemaName}
-----               BASE TABLE:  ${entity.BaseTable}
-----               PRIMARY KEY: ${entity.PrimaryKeys.map(pk => pk.Name).join(', ')}
------------------------------------------------------------
${createStatement}
AS
SELECT
    ${baseTableSelect}${context.parentFieldsSelect}${context.relatedFieldsSelect.length > 0 ? ',' : ''}${context.relatedFieldsSelect}${context.rootFieldsSelect}
FROM
    [${entity.SchemaName}].[${entity.BaseTable}] AS ${alias}${context.parentJoins ? '\n' + context.parentJoins : ''}${context.relatedFieldsJoins ? '\n' + context.relatedFieldsJoins : ''}${context.rootJoins}
${whereClause}GO`;
    }

    // ─── MATERIALIZATION ─────────────────────────────────────────────────

    /**
     * SQL Server materialized-table DDL. The create is **conditional** (only if the table
     * is absent) so a migration-provided `materialized_<Name>` table with bespoke indexing
     * is detected and reused rather than clobbered (plan §12). Emits the single-column
     * surrogate PRIMARY KEY, which is itself the required unique index.
     *
     * Returns a single GO-free batch: it is executed directly via `LogSQLAndExecute`
     * (`ds.query`, which doesn't split on `GO`), and the caller passes
     * `includeBatchSeparator: true` so the migration *file* still gets a `GO` after it.
     */
    generateMaterializedTableSQL(schema: string, tableName: string, columns: MaterializedColumnSpec[]): string {
        // Escape the closing bracket in every interpolated identifier (`]`→`]]`) so a column name from an
        // untrusted source (e.g. an external entity's remote field names) can't break out of its quoting — the
        // same hardening the refresh path applies via escId. SQLType is metadata-controlled (not an identifier).
        const esc = (n: string) => n.replace(/\]/g, ']]');
        const colLines = columns.map(
            (c) => `        [${esc(c.Name)}] ${SQLServerCodeGenProvider.appendDefaultStringCollation(c.SQLType)} ${c.Nullable ? 'NULL' : 'NOT NULL'}`,
        );
        const pkCols = columns.filter((c) => c.IsPrimaryKey).map((c) => c.Name);
        const pkClause = pkCols.length
            ? `,\n        CONSTRAINT [PK_${esc(tableName)}] PRIMARY KEY (${pkCols.map((n) => `[${esc(n)}]`).join(', ')})`
            : '';
        return `IF OBJECT_ID('[${esc(schema)}].[${esc(tableName)}]', 'U') IS NULL
BEGIN
    CREATE TABLE [${esc(schema)}].[${esc(tableName)}] (
${colLines.join(',\n')}${pkClause}
    );
END`;
    }

    /**
     * SQL Server wrapper-view DDL — the stable read contract over the materialized table.
     * Uses `CREATE OR ALTER VIEW` (SQL Server 2016 SP1+) so the same statement both creates
     * the view and atomically repoints it at a freshly-built table during refresh (plan §11.2).
     *
     * Returns a single GO-free batch (executed via `ds.query`); the caller adds the file
     * batch separator. `CREATE OR ALTER VIEW` is valid as the sole statement in its batch.
     */
    generateMaterializedWrapperViewSQL(schema: string, viewName: string, tableName: string): string {
        const esc = (n: string) => n.replace(/\]/g, ']]');
        return `CREATE OR ALTER VIEW [${esc(schema)}].[${esc(viewName)}]
AS
SELECT * FROM [${esc(schema)}].[${esc(tableName)}];`;
    }

    /**
     * SQL Server create-or-replace for a config-declared view. `CREATE OR ALTER VIEW`
     * (SQL Server 2016 SP1+) replaces the definition in place whatever its column shape, so
     * a changed body needs no drop and existing grants survive.
     *
     * Returns a single GO-free batch (executed via `ds.query`); the caller adds the file
     * batch separator. `CREATE OR ALTER VIEW` must be the sole statement in its batch.
     */
    override generateCreateOrReplaceViewSQL(schema: string, viewName: string, selectSQL: string): string {
        const esc = (n: string) => n.replace(/\]/g, ']]');
        return `CREATE OR ALTER VIEW [${esc(schema)}].[${esc(viewName)}]
AS
${this.trimStatementTerminator(selectSQL)}`;
    }

    /** SQL Server synthetic surrogate key: an auto-incrementing IDENTITY column. */
    getMaterializedSurrogateColumnType(): string {
        return 'int IDENTITY(1,1)';
    }

    /**
     * SQL Server KEYED surrogate key type: the combined-key SHA2_256 hash the refresh writes is a
     * fixed 64-char lowercase-hex string (`CONVERT(varchar(64), HASHBYTES('SHA2_256', …), 2)`), so
     * the minted entity's PK column is typed to MATCH the post-refresh physical column exactly —
     * avoiding the int-vs-hash divergence between CodeGen metadata and the rebuilt table.
     */
    getMaterializedHashSurrogateColumnType(): string {
        return 'varchar(64)';
    }

    // ─── CRUD ROUTINES ───────────────────────────────────────────────────

    /**
     * Generates the `spCreate` stored procedure for a SQL Server entity. Handles three
     * primary key strategies:
     *
     * 1. **Auto-increment**: Uses `SCOPE_IDENTITY()` to retrieve the generated key.
     * 2. **UNIQUEIDENTIFIER with default** (e.g., `NEWSEQUENTIALID()`): Uses an `OUTPUT`
     *    clause into a table variable with a two-branch `IF @PK IS NOT NULL` pattern so
     *    callers can optionally supply their own GUID or let the database default apply.
     * 3. **UNIQUEIDENTIFIER without default**: Falls back to `ISNULL(@PK, NEWID())`.
     * 4. **Composite / other PKs**: Constructs a multi-column WHERE clause for retrieval.
     *
     * The procedure always returns the newly created record via the entity's base view.
     * Includes GRANT EXECUTE permissions for authorized roles.
     */
    generateCRUDCreate(entity: EntityInfo): string {
        const spName = this.getCRUDRoutineName(entity, 'Create');
        const firstKey = entity.FirstPrimaryKey; // first-pk-ok: read only inside the UNIQUEIDENTIFIER branch, which is guarded by entity.PrimaryKeys.length === 1; the IDENTITY and composite branches iterate entity.PrimaryKeys
        const identityKey = entity.PrimaryKeys.find(k => k.AutoIncrement);
        const efString = this.generateCRUDParamString(entity.Fields, false);
        const permissions = this.generateCRUDPermissions(entity, spName, 'Create');
        // Expression defaults (#4000) are resolved into their parameters ahead of every INSERT
        // branch below. Empty for the common case, which keeps those procedures byte-identical.
        const assignmentSQL = this.GeneratePreInsertDefaultAssignments(entity);
        const defaultAssignments = assignmentSQL.length > 0 ? `${assignmentSQL}\n    ` : '';

        let preInsertCode = '';
        let outputCode = '';
        let selectInsertedRecord = '';
        let additionalFieldList = '';
        let additionalValueList = '';

        if (identityKey) {
            // IDENTITY key. On a composite key such as (TenantID, ID IDENTITY) the remaining key
            // columns are caller-supplied: they must be inserted and included in the row lookup.
            // For a single-column identity key callerSuppliedKeys is empty and nothing is added.
            const callerSuppliedKeys = entity.PrimaryKeys.filter(k => !k.AutoIncrement);
            additionalFieldList = callerSuppliedKeys.map(k => `[${k.Name}]`).join(',\n                ');
            additionalValueList = callerSuppliedKeys.map(k => `@${k.CodeName}`).join(',\n                ');
            const callerSuppliedKeyPredicates = callerSuppliedKeys.map(k => ` AND [${k.Name}] = @${k.CodeName}`).join('');
            selectInsertedRecord = this.buildCRUDReturnSelect(entity, `[${identityKey.Name}] = SCOPE_IDENTITY()${callerSuppliedKeyPredicates}`);
        } else if (firstKey.Type.toLowerCase().trim() === 'uniqueidentifier' && entity.PrimaryKeys.length === 1) {
            const hasDefaultValue = firstKey.DefaultValue && firstKey.DefaultValue.trim().length > 0;

            if (hasDefaultValue) {
                // UUID with DB default (e.g. NEWSEQUENTIALID()): two-branch INSERT —
                // one with caller-supplied PK, one letting the DB fill it in.
                // When there are no non-PK writable columns, omit the comma after the PK.
                const nonPkCols = this.generateInsertFieldString(entity, entity.Fields, '', true);
                const nonPkVals = this.generateInsertFieldString(entity, entity.Fields, '@', true);
                const hasNonPkFields = nonPkCols.trim().length > 0;
                const colSeparator = hasNonPkFields ? ',\n                ' : '';
                const valSeparator = hasNonPkFields ? ',\n                ' : '';

                preInsertCode = `DECLARE @InsertedRow TABLE ([${firstKey.Name}] UNIQUEIDENTIFIER)

    IF @${firstKey.Name} IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${entity.SchemaName}].[${entity.BaseTable}]
            (
                [${firstKey.Name}]${colSeparator}${nonPkCols}
            )
        OUTPUT INSERTED.[${firstKey.Name}] INTO @InsertedRow
        VALUES
            (
                @${firstKey.Name}${valSeparator}${nonPkVals}
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${entity.SchemaName}].[${entity.BaseTable}]
            (
                ${hasNonPkFields ? nonPkCols : `[${firstKey.Name}]`}
            )
        OUTPUT INSERTED.[${firstKey.Name}] INTO @InsertedRow
        VALUES
            (
                ${hasNonPkFields ? nonPkVals : `DEFAULT`}
            )
    END`;

                additionalFieldList = '';
                additionalValueList = '';
                outputCode = '';
                selectInsertedRecord = `DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [${firstKey.Name}] FROM @InsertedRow);\n    ` +
                    this.buildCRUDReturnSelect(entity, `[${firstKey.Name}] = @__mj_InsertedID`);
            } else {
                // UUID without DB default: generate via ISNULL(@PK, NEWID()).
                // PK is added via additionalFieldList; no leading comma — the
                // insertBlock logic below handles the separator.
                preInsertCode = `DECLARE @ActualID UNIQUEIDENTIFIER = ISNULL(@${firstKey.Name}, NEWID())`;
                additionalFieldList = '[' + firstKey.Name + ']';
                additionalValueList = '@ActualID';
                outputCode = '';
                selectInsertedRecord = this.buildCRUDReturnSelect(entity, `[${firstKey.Name}] = @ActualID`);
            }
        } else {
            // Composite PKs or single non-UUID PKs (e.g. string `Code` keys): the caller MUST
            // supply the PK on INSERT (no IDENTITY, no UUID-with-default). Add ALL PKs to the
            // additionalFieldList so they appear in the INSERT, and call generateInsertFieldString
            // below with excludePrimaryKey=true so it does NOT also emit them — otherwise the
            // INSERT would list the PK columns twice and SQL Server raises "The column name 'X'
            // is specified more than once". This pairs with the excludePrimaryKey=true argument
            // at the call sites at the bottom of this method.
            const pkColumns: string[] = [];
            const pkValues: string[] = [];
            for (const k of entity.PrimaryKeys) {
                pkColumns.push('[' + k.Name + ']');
                pkValues.push('@' + k.CodeName);
            }
            additionalFieldList = pkColumns.join(',\n                ');
            additionalValueList = pkValues.join(',\n                ');
            // #3526: a key column that allows NULL is matched NULL-safely, or a row inserted with a NULL key
            // part is never found again and the create reports "no rows returned". Index-friendly on SQL Server.
            const pkWhereClause = entity.PrimaryKeys.map(k => k.AllowsNull
                ? `([${k.Name}] = @${k.CodeName} OR ([${k.Name}] IS NULL AND @${k.CodeName} IS NULL))`
                : `[${k.Name}] = @${k.CodeName}`).join(' AND ');
            selectInsertedRecord = this.buildCRUDReturnSelect(entity, pkWhereClause);
        }

        // Build the INSERT column and value lists. For the non-hasDefaultValue branches,
        // additionalFieldList holds PK columns (without leading commas) and
        // generateInsertFieldString (with excludePrimaryKey=true) holds non-PK columns.
        // When the non-PK list is empty (PK-only entities), we must not emit a stray comma.
        let insertBlock = '';
        if (!preInsertCode.includes('INSERT INTO')) {
            const nonPkColumns = this.generateInsertFieldString(entity, entity.Fields, '', true);
            const nonPkValues = this.generateInsertFieldString(entity, entity.Fields, '@', true);
            const hasNonPkFields = nonPkColumns.trim().length > 0;
            const hasAdditionalFields = additionalFieldList.trim().length > 0;

            let columnList: string;
            let valueList: string;
            if (hasNonPkFields && hasAdditionalFields) {
                columnList = `${nonPkColumns},\n                ${additionalFieldList}`;
                valueList = `${nonPkValues},\n                ${additionalValueList}`;
            } else if (hasAdditionalFields) {
                columnList = additionalFieldList;
                valueList = additionalValueList;
            } else {
                columnList = nonPkColumns;
                valueList = nonPkValues;
            }

            insertBlock = `
    INSERT INTO
    [${entity.SchemaName}].[${entity.BaseTable}]
        (
            ${columnList}
        )
    ${outputCode}VALUES
        (
            ${valueList}
        )`;
        }

        return `
------------------------------------------------------------
----- CREATE PROCEDURE FOR ${entity.BaseTable}
------------------------------------------------------------
IF OBJECT_ID('[${entity.SchemaName}].[${spName}]', 'P') IS NOT NULL
    DROP PROCEDURE [${entity.SchemaName}].[${spName}];
GO

CREATE PROCEDURE [${entity.SchemaName}].[${spName}]
    ${efString}
AS
BEGIN
    SET NOCOUNT ON;
    ${defaultAssignments}${preInsertCode}${insertBlock}
    -- return the new record from the base view, which might have some calculated fields
    ${selectInsertedRecord}
END
GO${permissions}
    `;
    }

    /**
     * Builds the post-insert / post-update `SELECT` statement returned by a CRUD stored procedure.
     *
     * - When `entity.SaveReturnMode` is `'full'` (default), queries `SELECT *` (or `SELECT TOP 0 *`)
     *   from `[schema].[BaseView]` so calculated and joined columns are returned.
     * - When `entity.SaveReturnMode` is `'datestamps_only'`, queries only the primary key column(s)
     *   plus `__mj_CreatedAt` and `__mj_UpdatedAt` (via {@link EntityInfo.DatestampReturnFields})
     *   directly from `[schema].[BaseTable]`, avoiding the post-write `BaseView` joins and large
     *   payload columns while still returning DB-generated key and timestamp values.
     */
    protected buildCRUDReturnSelect(entity: EntityInfo, whereClause: string, topZero: boolean = false, isCreate: boolean = true): string {
        const topPrefix = topZero ? 'TOP 0 ' : '';
        if (IsDatestampsOnlyReturnMode(entity.SaveReturnMode, isCreate)) {
            const cols = entity.DatestampReturnFields.map(f => `[${f.Name}]`).join(', ');
            return `SELECT ${topPrefix}${cols} FROM [${entity.SchemaName}].[${entity.BaseTable}] WHERE ${whereClause}`;
        }
        return `SELECT ${topPrefix}* FROM [${entity.SchemaName}].[${entity.BaseView}] WHERE ${whereClause}`;
    }

    /**
     * Generates the `spUpdate` stored procedure for a SQL Server entity. Performs a standard
     * `UPDATE ... SET ... WHERE PK = @PK` and uses `@@ROWCOUNT` to detect whether the row
     * was found: if no rows were updated (e.g., stale PK or concurrent delete), returns an
     * empty result set with the base view's column structure (`SELECT TOP 0 ... WHERE 1=0`);
     * otherwise returns the updated record from the base view (or PK + datestamp columns from
     * the base table when `entity.SaveReturnMode === 'datestamps_only'`). Also generates the
     * `__mj_UpdatedAt` timestamp trigger if the entity has that column.
     */
    generateCRUDUpdate(entity: EntityInfo): string {
        const spName = this.getCRUDRoutineName(entity, 'Update');
        const efParamString = this.generateCRUDParamString(entity.Fields, true);
        const permissions = this.generateCRUDPermissions(entity, spName, 'Update');
        const hasUpdatedAtField = entity.Fields.find(f => f.Name.toLowerCase().trim() === EntityInfo.UpdatedAtFieldName.trim().toLowerCase()) !== undefined;
        const hasActiveUpdatedByField =
            this.IsUserAuditTrackingEnabledForEntity(entity) &&
            entity.Fields.some(f => !f.IsVirtual && f.Name.toLowerCase().trim() === EntityInfo.UpdatedByUserIDFieldName.trim().toLowerCase());
        const updatedAtTrigger = (hasUpdatedAtField || hasActiveUpdatedByField) ? this.generateTimestampTrigger(entity) : '';
        const updateFields = this.generateUpdateFieldString(entity.Fields, entity);
        const pkWhereClause = entity.PrimaryKeys.map(k => `[${k.Name}] = @${k.CodeName}`).join(' AND ');
        const isDatestampsOnly = IsDatestampsOnlyReturnMode(entity.SaveReturnMode, false);
        const selectUpdatedRecord = isDatestampsOnly
            ? this.buildCRUDReturnSelect(entity, pkWhereClause, false, false)
            : `SELECT
                                        *
                                    FROM
                                        [${entity.SchemaName}].[${entity.BaseView}]
                                    WHERE
                                        ${pkWhereClause}
                                    `;
        const selectEmptyRecord = this.buildCRUDReturnSelect(entity, '1=0', true, false);

        // PK-only entities (e.g. junction tables with only PK + __mj timestamp columns)
        // have no updatable fields. Generate a no-op SP that just returns the existing row
        // rather than emitting an invalid UPDATE with an empty SET clause.
        const hasUpdatableFields = updateFields.trim().length > 0;

        const spBody = hasUpdatableFields
            ? `    UPDATE
        [${entity.SchemaName}].[${entity.BaseTable}]
    SET
        ${updateFields}
    WHERE
        ${pkWhereClause}

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        ${selectEmptyRecord}
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        ${selectUpdatedRecord}`
            : `    -- No updatable fields (PK-only entity, e.g. junction table). Return the existing row.
    ${selectUpdatedRecord}`;

        return `
------------------------------------------------------------
----- UPDATE PROCEDURE FOR ${entity.BaseTable}
------------------------------------------------------------
IF OBJECT_ID('[${entity.SchemaName}].[${spName}]', 'P') IS NOT NULL
    DROP PROCEDURE [${entity.SchemaName}].[${spName}];
GO

CREATE PROCEDURE [${entity.SchemaName}].[${spName}]
    ${efParamString}
AS
BEGIN
    SET NOCOUNT ON;
${spBody}
END
GO
${permissions}
GO
${updatedAtTrigger}
        `;
    }

    /**
     * Generates the `spDelete` stored procedure for a SQL Server entity. Supports both
     * hard delete (`DELETE FROM`) and soft delete (`UPDATE ... SET __mj_DeletedAt = GETUTCDATE()`
     * with a guard against re-deleting already soft-deleted rows). Prepends any cascade
     * delete/update SQL for related entities. Uses `@@ROWCOUNT` to determine success:
     * returns the PK values on success or NULL PK values if no row was affected.
     */
    generateCRUDDelete(entity: EntityInfo, cascadeSQL: string): string {
        const spName = this.getCRUDRoutineName(entity, 'Delete');
        const permissions = this.generateCRUDPermissions(entity, spName, 'Delete');
        let sVariables = '';
        let sSelect = '';
        for (const k of entity.PrimaryKeys) {
            if (sVariables !== '') sVariables += ', ';
            sVariables += `@${k.CodeName} ${k.SQLFullType}`;
            if (sSelect !== '') sSelect += ', ';
            sSelect += `@${k.CodeName} AS [${k.Name}]`;
        }

        let deleteCode = `    WHERE
        ${entity.PrimaryKeys.map(k => `[${k.Name}] = @${k.CodeName}`).join(' AND ')}
`;
        if (entity.DeleteType === 'Hard') {
            const softISADescendants = this.getSoftISADescendantsBottomUp(entity);
            const softDescendantPurgeSQL = softISADescendants.map(desc => {
                const descWhere = entity.PrimaryKeys.map(k => `[${k.Name}] = @${k.CodeName}`).join(' AND ');
                return `    -- Mixed IS-A family (Hard parent -> Soft child): purge soft-deleted child row so Hard parent delete wins (#6805)\n    DELETE FROM\n        [${desc.SchemaName}].[${desc.BaseTable}]\n    WHERE\n        ${descWhere}\n        AND [${EntityInfo.DeletedAtFieldName}] IS NOT NULL;\n\n`;
            }).join('');
            deleteCode = `${softDescendantPurgeSQL}    DELETE FROM
        [${entity.SchemaName}].[${entity.BaseTable}]
${deleteCode}`;
        } else {
            deleteCode = `    UPDATE
        [${entity.SchemaName}].[${entity.BaseTable}]
    SET
        ${EntityInfo.DeletedAtFieldName} = GETUTCDATE()
${deleteCode}        AND ${EntityInfo.DeletedAtFieldName} IS NULL -- don't update the record if it's already been deleted via a soft delete`;
        }

        let sNullSelect = '';
        for (const k of entity.PrimaryKeys) {
            if (sNullSelect !== '') sNullSelect += ', ';
            sNullSelect += `NULL AS [${k.Name}]`;
        }

        return `
------------------------------------------------------------
----- DELETE PROCEDURE FOR ${entity.BaseTable}
------------------------------------------------------------
IF OBJECT_ID('[${entity.SchemaName}].[${spName}]', 'P') IS NOT NULL
    DROP PROCEDURE [${entity.SchemaName}].[${spName}];
GO

CREATE PROCEDURE [${entity.SchemaName}].[${spName}]
    ${sVariables}
AS
BEGIN
    SET NOCOUNT ON;${cascadeSQL}

${deleteCode}

    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT ${sNullSelect} -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT ${sSelect} -- Return the primary key values to indicate we successfully deleted the record
END
GO${permissions}
    `;
    }

    // ─── TRIGGERS ────────────────────────────────────────────────────────

    /**
     * Generates a SQL Server `AFTER UPDATE` trigger that automatically sets the
     * `__mj_UpdatedAt` column to `GETUTCDATE()` on every update. The trigger joins
     * the base table to the `INSERTED` pseudo-table on all primary key columns to
     * target only the affected rows. Returns an empty string if the entity does not
     * have an `__mj_UpdatedAt` field.
     */
    generateTimestampTrigger(entity: EntityInfo): string {
        const updatedAtField = entity.Fields.find(f => f.Name.toLowerCase().trim() === EntityInfo.UpdatedAtFieldName.toLowerCase().trim());
        const updatedByField = this.IsUserAuditTrackingEnabledForEntity(entity)
            ? entity.Fields.find(f => !f.IsVirtual && f.Name.toLowerCase().trim() === EntityInfo.UpdatedByUserIDFieldName.toLowerCase().trim())
            : undefined;
        if (!updatedAtField && !updatedByField) return '';

        const pkJoin = entity.PrimaryKeys.map(k => `_organicTable.[${k.Name}] = I.[${k.Name}]`).join(' AND ');

        if (updatedAtField && !updatedByField) {
            return `
------------------------------------------------------------
----- TRIGGER FOR ${EntityInfo.UpdatedAtFieldName} field for the ${entity.BaseTable} table
------------------------------------------------------------
IF OBJECT_ID('[${entity.SchemaName}].[trgUpdate${entity.BaseTableCodeName}]', 'TR') IS NOT NULL
    DROP TRIGGER [${entity.SchemaName}].[trgUpdate${entity.BaseTableCodeName}];
GO
CREATE TRIGGER [${entity.SchemaName}].trgUpdate${entity.BaseTableCodeName}
ON [${entity.SchemaName}].[${entity.BaseTable}]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([${EntityInfo.UpdatedAtFieldName}])
    BEGIN
        UPDATE
            [${entity.SchemaName}].[${entity.BaseTable}]
        SET
            ${EntityInfo.UpdatedAtFieldName} = GETUTCDATE()
        FROM
            [${entity.SchemaName}].[${entity.BaseTable}] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            ${pkJoin};
    END
END;
GO`;
        }

        const headerFields: string[] = [];
        if (updatedAtField) {
            headerFields.push(EntityInfo.UpdatedAtFieldName);
        }
        if (updatedByField) {
            headerFields.push(EntityInfo.UpdatedByUserIDFieldName);
        }
        const userMismatchWhere = `(I.[${EntityInfo.UpdatedByUserIDFieldName}] IS NULL AND @__mj_SessionUserID IS NOT NULL)
            OR (I.[${EntityInfo.UpdatedByUserIDFieldName}] IS NOT NULL AND @__mj_SessionUserID IS NULL)
            OR I.[${EntityInfo.UpdatedByUserIDFieldName}] <> @__mj_SessionUserID`;

        const triggerBody = updatedAtField
            ? `    DECLARE @__mj_SessionUserID UNIQUEIDENTIFIER = ${this.SessionUserExpression};
    IF NOT UPDATE([${EntityInfo.UpdatedAtFieldName}])
    BEGIN
        UPDATE
            [${entity.SchemaName}].[${entity.BaseTable}]
        SET
            ${EntityInfo.UpdatedAtFieldName} = GETUTCDATE(),
            [${EntityInfo.UpdatedByUserIDFieldName}] = @__mj_SessionUserID
        FROM
            [${entity.SchemaName}].[${entity.BaseTable}] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            ${pkJoin};
    END
    ELSE
    BEGIN
        UPDATE
            [${entity.SchemaName}].[${entity.BaseTable}]
        SET
            [${EntityInfo.UpdatedByUserIDFieldName}] = @__mj_SessionUserID
        FROM
            [${entity.SchemaName}].[${entity.BaseTable}] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            ${pkJoin}
        WHERE
            ${userMismatchWhere};
    END`
            : `    DECLARE @__mj_SessionUserID UNIQUEIDENTIFIER = ${this.SessionUserExpression};
    UPDATE
        [${entity.SchemaName}].[${entity.BaseTable}]
    SET
        [${EntityInfo.UpdatedByUserIDFieldName}] = @__mj_SessionUserID
    FROM
        [${entity.SchemaName}].[${entity.BaseTable}] AS _organicTable
    INNER JOIN
        INSERTED AS I ON
        ${pkJoin}
    WHERE
        ${userMismatchWhere};`;

        return `
------------------------------------------------------------
----- TRIGGER FOR ${headerFields.join(' / ')} field(s) for the ${entity.BaseTable} table
------------------------------------------------------------
IF OBJECT_ID('[${entity.SchemaName}].[trgUpdate${entity.BaseTableCodeName}]', 'TR') IS NOT NULL
    DROP TRIGGER [${entity.SchemaName}].[trgUpdate${entity.BaseTableCodeName}];
GO
CREATE TRIGGER [${entity.SchemaName}].trgUpdate${entity.BaseTableCodeName}
ON [${entity.SchemaName}].[${entity.BaseTable}]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF TRIGGER_NESTLEVEL(@@PROCID) > 1
        RETURN;
${triggerBody}
END;
GO`;
    }

    // ─── INDEXES ─────────────────────────────────────────────────────────

    /**
     * Generates conditional `CREATE INDEX` statements for all foreign key columns on an entity.
     * Each index uses the naming convention `IDX_AUTO_MJ_FKEY_{Table}_{Column}`, truncated
     * to 128 characters (SQL Server's identifier length limit). Each statement is guarded by an
     * `IF NOT EXISTS` that skips it when the generated name exists **or** when another unfiltered
     * index already leads with the column (#6466), so a hand-written index is not duplicated.
     */
    protected tableToken(entity: EntityInfo): string {
        return entity.BaseTableCodeName;
    }

    protected columnToken(f: EntityFieldInfo): string {
        return f.CodeName;
    }

    protected formatIndexStatement(entity: EntityInfo, f: EntityFieldInfo, indexName: string): string {
        // The guard changed once for #6466 (every entity's .index.generated.sql is rewritten on
        // the first run after it). Keep it stable from here: `writeFileIfChanged` compares
        // generated file content, so even a whitespace change rewrites every index file.
        return `-- Index for foreign key ${f.Name} in table ${entity.BaseTable}
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
${this.existingIndexGuard(entity, [f], indexName)}
)
CREATE INDEX ${indexName} ON [${entity.SchemaName}].[${entity.BaseTable}] ([${f.Name}]);`;
    }

    /**
     * The body of the `IF NOT EXISTS (...)` guard on a generated index (#6466): one row when the
     * generated name already exists on the table, or when any other enabled, unfiltered index on
     * the table has `fields` as its leading key columns, in order. Included columns do not count.
     *
     * Kept inside ONE `EXISTS (...)` (a `UNION ALL`) so the statement keeps the
     * `IF NOT EXISTS (...) CREATE INDEX` shape the PostgreSQL migration converter recognizes.
     */
    protected existingIndexGuard(entity: EntityInfo, fields: EntityFieldInfo[], indexName: string): string {
        const table = `OBJECT_ID('[${entity.SchemaName}].[${entity.BaseTable}]')`;
        const leading = fields
            .map((f, i) => `(ic.key_ordinal = ${i + 1} AND COL_NAME(ic.object_id, ic.column_id) = '${f.Name.replace(/'/g, "''")}')`)
            .join(' OR ');
        return `    SELECT 1
    FROM sys.indexes
    WHERE name = '${indexName}'
    AND object_id = ${table}
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = ${table}
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND (${leading})
    ) = ${fields.length}`;
    }

    protected softPrimaryKeyIndexPrefix(): string {
        return 'IDX_AUTO_MJ_SOFTPK_';
    }

    /**
     * SQL Server refuses `NVARCHAR(MAX)` (and the other LOB types) as an index KEY column
     * outright, regardless of the data it holds. `Length === -1` is how MJ spells MAX.
     *
     * Note the trap this closes: a source schema that declares a key column with no explicit
     * length maps to `NVARCHAR(MAX)`, and the index then vanishes without complaint. The base
     * class turns that into a comment in the generated file naming the offending columns,
     * rather than an empty one.
     */
    protected isIndexableKeyColumn(f: EntityFieldInfo): boolean {
        return f.Length !== -1;
    }

    /**
     * SQL Server refuses an unbounded column as an index key (error 1919), so the statement fails
     * on every run. A key wider than 1,700 bytes is created with only a warning (1945), and any
     * later insert or update of a longer value then fails. `Length` is in bytes for `nvarchar`.
     */
    protected ForeignKeyIndexSkipReason(f: EntityFieldInfo): string | null {
        if (!this.isIndexableKeyColumn(f)) {
            return 'unbounded, which SQL Server cannot use as an index key';
        }
        if (f.Length > SQLServerCodeGenProvider.MAX_NONCLUSTERED_INDEX_KEY_BYTES) {
            return `${f.Length} bytes, over SQL Server's ${SQLServerCodeGenProvider.MAX_NONCLUSTERED_INDEX_KEY_BYTES}-byte index key limit`;
        }
        return null;
    }

    protected formatCompositeIndexStatement(entity: EntityInfo, fields: EntityFieldInfo[], indexName: string): string {
        const cols = fields.map(f => `[${f.Name}]`).join(', ');
        return `-- Index for the soft primary key (${fields.map(f => f.Name).join(', ')}) in table ${entity.BaseTable}.
-- The key is metadata-only — no PRIMARY KEY constraint — so without this the per-record
-- existence check on the create path scans the whole table.
-- Skipped when the index exists or another unfiltered index already leads with these columns.
IF NOT EXISTS (
${this.existingIndexGuard(entity, fields, indexName)}
)
CREATE INDEX ${indexName} ON [${entity.SchemaName}].[${entity.BaseTable}] (${cols});`;
    }

    // ─── FULL-TEXT SEARCH ────────────────────────────────────────────────

    /**
     * True: the `CREATE FULLTEXT INDEX … KEY INDEX <name>` below names the table's unique
     * primary-key index, so CodeGen must resolve that name before the DDL can be composed.
     * See {@link CodeGenDatabaseProvider.FullTextIndexNeedsPrimaryKeyIndexName}.
     */
    override get FullTextIndexNeedsPrimaryKeyIndexName(): boolean {
        return true;
    }

    /**
     * Generates SQL Server full-text search infrastructure for an entity, conditionally
     * producing up to three components based on entity metadata flags:
     *
     * 1. **Full-text catalog** (`FullTextCatalogGenerated`): `CREATE FULLTEXT CATALOG` if
     *    one doesn't already exist, defaulting to `MJ_FullTextCatalog`.
     * 2. **Full-text index** (`FullTextIndexGenerated`): Drops any existing FT index on the
     *    table, then creates a new one covering the specified search fields with English language.
     * 3. **Search function** (`FullTextSearchFunctionGenerated`): An inline table-valued
     *    function that wraps `CONTAINS()` to return matching primary key values.
     *
     * @returns The generated SQL and the resolved function name for permission grants.
     */
    /**
     * SQL Server charges full-text search through the fulltext population service rather than a
     * trigger: `CREATE FULLTEXT INDEX` puts the table under continuous change tracking, so every
     * INSERT/UPDATE/DELETE that touches an indexed column queues crawl work, and the index itself
     * occupies catalog storage. The generated script also DROPs and RECREATEs the index, which means
     * a full re-crawl of the table each time this entity's SQL is applied.
     */
    FullTextSearchCostDisclosure(entity: EntityInfo, searchFields: EntityFieldInfo[]): string | null {
        if (!entity.FullTextIndexGenerated) {
            return null;
        }
        const fields = searchFields.map((f: EntityFieldInfo) => f.Name).join(', ');
        return `Full-text search on ${entity.SchemaName}.${entity.BaseTable} adds a PERMANENT cost: the `
            + `fulltext index over (${fields}) puts the table under change tracking, so every write to an `
            + `indexed column queues population work, and this script DROPs and RECREATEs the index — a full `
            + `re-crawl of the table on every apply. Clearing the entity's full-text flags later does not drop `
            + `the index or the catalog.`;
    }

    generateFullTextSearch(entity: EntityInfo, searchFields: EntityFieldInfo[], primaryKeyIndexName: string): FullTextSearchResult {
        let sql = '';
        const catalogName = entity.FullTextCatalog && entity.FullTextCatalog.length > 0
            ? entity.FullTextCatalog
            : dbDatabase + '_FullTextCatalog';

        if (entity.FullTextCatalogGenerated) {
            sql += `                -- CREATE THE FULL TEXT CATALOG
                IF NOT EXISTS (
                    SELECT * FROM sys.fulltext_catalogs WHERE name = '${catalogName}'
                )
                    CREATE FULLTEXT CATALOG ${catalogName};
                GO
    `;
        }

        if (entity.FullTextIndexGenerated) {
            const fullTextFields = searchFields.map(f => `${f.Name} LANGUAGE 'English'`).join(', ');
            sql += `                -- DROP AND RECREATE THE FULL TEXT INDEX
                IF EXISTS (
                    SELECT * FROM sys.fulltext_indexes
                    WHERE object_id = OBJECT_ID('${entity.SchemaName}.${entity.BaseTable}')
                )
                BEGIN
                    DROP FULLTEXT INDEX ON [${entity.SchemaName}].[${entity.BaseTable}];
                END
                GO

                IF NOT EXISTS (
                    SELECT * FROM sys.fulltext_indexes
                    WHERE object_id = OBJECT_ID('${entity.SchemaName}.${entity.BaseTable}')
                )
                BEGIN
                    CREATE FULLTEXT INDEX ON [${entity.SchemaName}].[${entity.BaseTable}]
                    (${fullTextFields})
                    KEY INDEX ${primaryKeyIndexName}
                    ON ${catalogName};
                END
                GO
    `;
        }

        const functionName = entity.FullTextSearchFunction && entity.FullTextSearchFunction.length > 0
            ? entity.FullTextSearchFunction
            : `fnSearch${entity.CodeName}`;

        if (entity.FullTextSearchFunctionGenerated) {
            const fullTextFieldsSimple = searchFields.map(f => '[' + f.Name + ']').join(', ');
            const pkeyList = entity.PrimaryKeys.map(pk => '[' + pk.Name + ']').join(', ');
            sql += `                -- DROP AND RECREATE THE FULL TEXT SEARCH FUNCTION
                IF OBJECT_ID('${entity.SchemaName}.${functionName}', 'IF') IS NOT NULL
                    DROP FUNCTION ${entity.SchemaName}.${functionName};
                GO
                CREATE FUNCTION ${entity.SchemaName}.${functionName} (@searchTerm NVARCHAR(255))
                RETURNS TABLE
                AS
                RETURN (
                    SELECT ${pkeyList}
                    FROM [${entity.SchemaName}].[${entity.BaseTable}]
                    WHERE CONTAINS((${fullTextFieldsSimple}), @searchTerm)
                )
                GO
    `;
        }

        return { sql, functionName };
    }

    // ─── RECURSIVE FUNCTIONS (ROOT ID) ───────────────────────────────────

    /**
     * Generates a SQL Server inline table-valued function that resolves the root ancestor ID
     * for a self-referencing foreign key hierarchy. Uses a recursive CTE starting from the
     * given record (or its parent if provided), walking up the parent chain until it finds
     * a record with a NULL parent pointer. Enforces a maximum recursion depth of 100 to
     * prevent infinite loops from circular references. The function is named
     * `fn{BaseTable}{FieldName}_GetRootID` and returns a single-column result (`RootID`),
     * designed to be consumed via `OUTER APPLY` in the entity's base view.
     */
    // ─── RECURSIVE HIERARCHY FUNCTIONS ──────────────────────────────────

    /**
     * Generates a SQL Server inline table-valued function (ITVF) that calculates hierarchy metadata
     * (RootID, Depth, Path, IsLeaf, ChildCount) for a record in a table with a self-referencing foreign key.
     * The function is named `fn{BaseTable}{FieldName}_GetHierarchyMeta`.
     */
    generateHierarchyMetaFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = entity.FirstPrimaryKey.SQLFullType; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const schemaName = entity.SchemaName;
        const tableName = entity.BaseTable;
        const fieldName = field.Name;
        const functionName = `fn${entity.BaseTable}${fieldName}_GetHierarchyMeta`;

        return `------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [${tableName}].[${fieldName}]
------------------------------------------------------------
IF OBJECT_ID('[${schemaName}].[${functionName}]', 'IF') IS NOT NULL
    DROP FUNCTION [${schemaName}].[${functionName}];
GO

CREATE FUNCTION [${schemaName}].[${functionName}]
(
    @RecordID ${primaryKeyType},
    @ParentID ${primaryKeyType}
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [${primaryKey}],
            [${fieldName}],
            0 AS [Depth],
            CAST('/' + CAST([${primaryKey}] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}]
        WHERE
            [${primaryKey}] = @RecordID

        UNION ALL

        SELECT
            p.[${primaryKey}],
            p.[${fieldName}],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[${primaryKey}] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}] p
        INNER JOIN
            CTE_Ancestors c ON p.[${primaryKey}] = c.[${fieldName}]
        WHERE
            c.[Depth] < 100
    )
    SELECT TOP 1
        a.[${primaryKey}] AS [RootID],
        a.[Depth] AS [Depth],
        a.[Path] AS [Path],
        CAST(CASE WHEN ch.[ChildCount] > 0 THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        ch.[ChildCount] AS [ChildCount]
    FROM
        CTE_Ancestors a
    OUTER APPLY (
        SELECT COUNT(1) AS [ChildCount]
        FROM [${schemaName}].[${tableName}]
        WHERE [${fieldName}] = @RecordID
    ) ch
    WHERE
        a.[${fieldName}] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO
`;
    }

    /**
     * Generates a SQL Server inline TVF that returns all descendant records of an arbitrary root node
     * with an optional maximum relative depth parameter.
     * The function is named `fn{BaseTable}{FieldName}_GetDescendants`.
     */
    generateDescendantsFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = entity.FirstPrimaryKey.SQLFullType; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const schemaName = entity.SchemaName;
        const tableName = entity.BaseTable;
        const fieldName = field.Name;
        const functionName = `fn${entity.BaseTable}${fieldName}_GetDescendants`;

        return `------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [${tableName}].[${fieldName}]
------------------------------------------------------------
IF OBJECT_ID('[${schemaName}].[${functionName}]', 'IF') IS NOT NULL
    DROP FUNCTION [${schemaName}].[${functionName}];
GO

CREATE FUNCTION [${schemaName}].[${functionName}]
(
    @RootID ${primaryKeyType},
    @MaxDepth INT = NULL
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Descendants AS (
        SELECT
            [${primaryKey}],
            [${fieldName}],
            0 AS [RelativeDepth],
            CAST('/' + CAST([${primaryKey}] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}]
        WHERE
            [${primaryKey}] = @RootID

        UNION ALL

        SELECT
            c.[${primaryKey}],
            c.[${fieldName}],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[${primaryKey}] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}] c
        INNER JOIN
            CTE_Descendants p ON c.[${fieldName}] = p.[${primaryKey}]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[${primaryKey}] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${schemaName}].[${tableName}] WHERE [${fieldName}] = d.[${primaryKey}]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${schemaName}].[${tableName}] WHERE [${fieldName}] = d.[${primaryKey}]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO
`;
    }

    /**
     * Generates a SQL Server inline TVF that returns all ancestors of an arbitrary node walking upward.
     * The function is named `fn{BaseTable}{FieldName}_GetAncestors`.
     */
    generateAncestorsFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = entity.FirstPrimaryKey.SQLFullType; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const schemaName = entity.SchemaName;
        const tableName = entity.BaseTable;
        const fieldName = field.Name;
        const functionName = `fn${entity.BaseTable}${fieldName}_GetAncestors`;

        return `------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [${tableName}].[${fieldName}]
------------------------------------------------------------
IF OBJECT_ID('[${schemaName}].[${functionName}]', 'IF') IS NOT NULL
    DROP FUNCTION [${schemaName}].[${functionName}];
GO

CREATE FUNCTION [${schemaName}].[${functionName}]
(
    @RecordID ${primaryKeyType}
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [${primaryKey}],
            [${fieldName}],
            0 AS [LevelUp],
            CAST('/' + CAST([${primaryKey}] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}]
        WHERE
            [${primaryKey}] = @RecordID

        UNION ALL

        SELECT
            p.[${primaryKey}],
            p.[${fieldName}],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[${primaryKey}] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${schemaName}].[${tableName}] p
        INNER JOIN
            CTE_Ancestors c ON p.[${primaryKey}] = c.[${fieldName}]
        WHERE
            c.[LevelUp] < 100
    )
    SELECT
        a.[${primaryKey}] AS [ID],
        a.[LevelUp],
        a.[Path]
    FROM
        CTE_Ancestors a
);
GO
`;
    }

    /** @inheritdoc */
    generateHierarchyFieldSelect(_entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const rootFieldName = `Root${field.Name}`;
        const depthFieldName = `${field.Name}Depth`;
        const pathFieldName = `${field.Name}Path`;
        const isLeafFieldName = `${field.Name}IsLeaf`;
        const childCountFieldName = `${field.Name}ChildCount`;
        return `${alias}.RootID AS [${rootFieldName}],
    ${alias}.Depth AS [${depthFieldName}],
    ${alias}.Path AS [${pathFieldName}],
    ${alias}.IsLeaf AS [${isLeafFieldName}],
    ${alias}.ChildCount AS [${childCountFieldName}]`;
    }

    /**
     * Generates a SQL Server `OUTER APPLY` clause to join the hierarchy metadata inline TVF
     * into the entity's base view.
     */
    generateHierarchyFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const classNameFirstChar = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const schemaName = entity.SchemaName;
        const functionName = `fn${entity.BaseTable}${field.Name}_GetHierarchyMeta`;
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: hierarchy TVF argument; sql_codegen.getHierarchyFKs skips composite-key entities and the TVF generator throws for them
        return `OUTER APPLY\n    [${schemaName}].[${functionName}]([${classNameFirstChar}].[${primaryKey}], [${classNameFirstChar}].[${field.Name}]) AS ${alias}`;
    }

    /**
     * Generates a SQL Server inline table-valued function (ITVF) that calculates the top-level root
     * record ID for a self-referencing foreign key hierarchy. The function is named
     * `fn{BaseTable}{FieldName}_GetRootID` and returns a single-column result (`RootID`),
     * designed to be consumed via `OUTER APPLY` in the entity's base view.
     */
    generateRootIDFunction(entity: EntityInfo, field: EntityFieldInfo): string {
        if (entity.PrimaryKeys.length !== 1) {
            throw new Error(`[Hierarchy] Entity '${entity.Name}' has ${entity.PrimaryKeys.length} primary key fields. MemberJunction hierarchy TVF generation requires a single-column primary key.`);
        }
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const primaryKeyType = entity.FirstPrimaryKey.SQLFullType; // first-pk-ok: guarded by the PrimaryKeys.length !== 1 throw above; hierarchy TVFs are single-column by design
        const schemaName = entity.SchemaName;
        const tableName = entity.BaseTable;
        const fieldName = field.Name;
        const functionName = `fn${entity.BaseTable}${fieldName}_GetRootID`;

        return `------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [${tableName}].[${fieldName}]
------------------------------------------------------------
IF OBJECT_ID('[${schemaName}].[${functionName}]', 'IF') IS NOT NULL
    DROP FUNCTION [${schemaName}].[${functionName}];
GO

CREATE FUNCTION [${schemaName}].[${functionName}]
(
    @RecordID ${primaryKeyType},
    @ParentID ${primaryKeyType}
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_RootParent AS (
        SELECT
            [${primaryKey}],
            [${fieldName}],
            [${primaryKey}] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${schemaName}].[${tableName}]
        WHERE
            [${primaryKey}] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[${primaryKey}],
            c.[${fieldName}],
            c.[${primaryKey}] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${schemaName}].[${tableName}] c
        INNER JOIN
            CTE_RootParent p ON c.[${primaryKey}] = p.[${fieldName}]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [${fieldName}] IS NULL
    ORDER BY
        [RootParentID]
);
GO
`;
    }

    /** @inheritdoc */
    generateRootFieldSelect(_entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const rootFieldName = `Root${field.Name}`;
        return `${alias}.RootID AS [${rootFieldName}]`;
    }

    /**
     * Generates a SQL Server `OUTER APPLY` clause to join the root ID inline table-valued
     * function into the entity's base view. The function is invoked with the record's primary
     * key and the self-referencing FK value as arguments.
     */
    generateRootFieldJoin(entity: EntityInfo, field: EntityFieldInfo, alias: string): string {
        const classNameFirstChar = entity.BaseTableCodeName.charAt(0).toLowerCase();
        const schemaName = entity.SchemaName;
        const functionName = `fn${entity.BaseTable}${field.Name}_GetRootID`;
        const primaryKey = entity.FirstPrimaryKey.Name; // first-pk-ok: hierarchy TVF argument; sql_codegen.getHierarchyFKs skips composite-key entities and the TVF generator throws for them
        return `OUTER APPLY\n    [${schemaName}].[${functionName}]([${classNameFirstChar}].[${primaryKey}], [${classNameFirstChar}].[${field.Name}]) AS ${alias}`;
    }

    // ─── PERMISSIONS ─────────────────────────────────────────────────────

    /**
     * B3: roles with a blank `SQLName` are app-tier-only BY DESIGN (decision D3a) — the grant
     * emitters skip them, and this makes the skip visible: one INFO line per role per run, so
     * "why doesn't my role work for direct SQL?" is answerable without reading provider source.
     */
    private _appTierOnlyRolesLogged = new Set<string>();
    private logAppTierOnlyRoleSkip(roleName: string | null | undefined): void {
        const name = (roleName ?? '').trim();
        if (!name || this._appTierOnlyRolesLogged.has(name)) return;
        this._appTierOnlyRolesLogged.add(name);
        logStatus(`   ℹ️  Role '${name}' is app-tier-only (no SQLName); no DB grants emitted.`);
    }

    /** Service-protected DENY skips are warned once per role per run (see generateFieldSecurityDenies). */
    private _serviceProtectedDenySkipsWarned = new Set<string>();

    /**
     * Reconciliation preamble (decision D7): REVOKE every live catalog permission entry on
     * this object held by a MANAGED role, so the GRANTs/DENYs that follow re-assert exactly
     * the current desired state. This is what makes REMOVAL take effect — deleting an
     * `EntityPermission` or `EntityFieldPermission` row stops the assert, and the standing
     * REVOKE clears the stale grant/deny on the next run (the assert-only model never revoked
     * anything; a deleted Deny row would otherwise block direct users forever). Removing a
     * DENY is also spelled REVOKE. Grants to principals outside the managed scope are not in
     * the snapshot and are never touched. Empty when no run context (e.g. catalog unreadable)
     * — emission degrades to the historical assert-only behavior.
     */
    private generateManagedPermissionRevokes(schemaName: string, objectName: string): string {
        const context = this._fieldSecurityRunContext;
        if (!context) return '';
        const entries = context.CatalogPermissions.get(`${schemaName}.${objectName}`.toLowerCase());
        if (!entries || entries.length === 0) return '';
        let sOutput = '';
        for (const entry of entries) {
            const column = entry.ColumnName ? ` ([${entry.ColumnName}])` : '';
            sOutput += `\nREVOKE ${entry.PermissionName}${column} ON [${schemaName}].[${objectName}] FROM [${entry.RoleName}]`;
        }
        return sOutput;
    }

    /**
     * Field-level security column DENYs: for each role holding a `ReadAccess = 'Deny'` row on
     * this entity's fields, emit `DENY SELECT ([col], ...) ON [schema].[BaseView] TO [role]` so
     * a SQL user connecting DIRECTLY with that role cannot read the denied columns. Constraints:
     *  - **Only when the entity has `EnableFieldLevelSecurity`.** Rows on a disabled entity are
     *    retained but inactive at the app tier, so mirroring them would make the two tiers
     *    disagree — and the DB tier is the one an administrator cannot see. Disabling an entity
     *    revokes its DENYs on the next run via the reconciliation pass below.
     *  - **Explicit `ReadAccess = 'Deny'` only** — never synthesized from a `No Access` or a
     *    missing row. `No Access` is neutral and blocks nothing on its own, so mirroring it
     *    would make the DB tier stricter than the app tier rather than the conservative subset
     *    it is meant to be. The emitted pattern stays object-level GRANT + column-level DENY,
     *    avoiding SQL Server's column-GRANT-overrides-object-DENY quirk entirely.
     *  - **Custom roles only** — the orchestrator's run context excludes the standard
     *    UI/Developer/Integration roles from `RoleSQLNameByID`, so Deny rows against them are
     *    app-tier-enforced only (MJ_Connect keeps its cdp_* memberships).
     *  - **Service-login backstop**: a role any protected principal is a member of is skipped
     *    with a prominent warning — a DENY there would strip the column from the API service
     *    login itself (DENY beats every sibling role's GRANT).
     *  - **Unrestrictable targets** (PKs, `__mj_` columns, the security/identity entities) are
     *    filtered defensively even though save-time guards should make such rows impossible.
     */
    private generateFieldSecurityDenies(
        entity: EntityInfo,
        targetSchemaName: string = entity.SchemaName,
        targetViewName: string = entity.BaseView,
    ): string {
        const context = this._fieldSecurityRunContext;
        if (!context) return '';
        if (!entity.EnableFieldLevelSecurity) return ''; // rules retained but inactive — mirror nothing
        const deniedColumnsByRole = new Map<string, string[]>();
        for (const field of entity.Fields) {
            if (!field.HasFieldPermissions) continue;
            if (field.IsUnrestrictableField || field.IsOnUnrestrictableEntity) continue; // defensive — save-time guards should prevent these rows
            for (const fp of field.FieldPermissions) {
                if ((fp.ReadAccess ?? '').trim().toLowerCase() !== 'deny') continue;
                const sqlName = context.RoleSQLNameByID.get((fp.RoleID ?? '').trim().toLowerCase());
                if (!sqlName) continue; // blank SQLName (app-tier-only) or standard role (never DB-mirrored)
                if (context.ServiceProtectedRoleSQLNames.has(sqlName.trim().toLowerCase())) {
                    if (!this._serviceProtectedDenySkipsWarned.has(sqlName)) {
                        this._serviceProtectedDenySkipsWarned.add(sqlName);
                        LogWarning(
                            `   ⚠️  SKIPPED field-security DENY to role '${sqlName}': a protected service login is a member of this role. ` +
                            `A column DENY here would strip the column from the service login itself (DENY beats every sibling GRANT) and break the API for all users. ` +
                            `Remove the service login from the role to enable DB-tier enforcement; app-tier enforcement is unaffected.`
                        );
                    }
                    continue;
                }
                const columns = deniedColumnsByRole.get(sqlName) ?? [];
                if (!columns.includes(field.Name)) columns.push(field.Name);
                deniedColumnsByRole.set(sqlName, columns);
            }
        }
        let sOutput = '';
        for (const [sqlName, columns] of [...deniedColumnsByRole.entries()].sort(([a], [b]) => ordinalCompare(a, b))) {
            sOutput += `\nDENY SELECT (${columns.map(c => `[${c}]`).join(', ')}) ON [${targetSchemaName}].[${targetViewName}] TO [${sqlName}]`;
        }
        return sOutput;
    }

    /** @inheritdoc */
    override GenerateViewPermissionsForTarget(
        entity: EntityInfo,
        targetSchemaName: string,
        targetViewName: string,
    ): string {
        const deniedRoles = new Set<string>();
        for (const ep of entity.Permissions) {
            if (ep.RoleSQLName && ep.RoleSQLName.length > 0 && ep.IsDeny && ep.CanRead === true) {
                deniedRoles.add(ep.RoleSQLName.toLowerCase());
            }
        }

        const grantedRoles: string[] = [];
        const seenRoles = new Set<string>();
        for (const ep of entity.Permissions) {
            if (ep.RoleSQLName && ep.RoleSQLName.length > 0) {
                if (ep.IsDeny || ep.CanRead === false) {
                    continue;
                }
                const key = ep.RoleSQLName.toLowerCase();
                if (!deniedRoles.has(key) && !seenRoles.has(key)) {
                    seenRoles.add(key);
                    grantedRoles.push(`[${ep.RoleSQLName}]`);
                }
            } else {
                this.logAppTierOnlyRoleSkip(ep.Role);
            }
        }

        const sOutput = grantedRoles.length > 0
            ? `GRANT SELECT ON [${targetSchemaName}].[${targetViewName}] TO ${grantedRoles.join(', ')}`
            : '';
        // Order matters: wipe (REVOKE within the managed scope) → assert grants → assert
        // field-security DENYs. The whole body executes every run via applyPermissions.
        const revokes = this.generateManagedPermissionRevokes(targetSchemaName, targetViewName);
        const grants = (sOutput === '' ? '' : '\n') + sOutput;
        const denies = this.generateFieldSecurityDenies(entity, targetSchemaName, targetViewName);
        return revokes + grants + denies;
    }

    /** @inheritdoc */
    override GenerateDisabledViewRevokePermissionsForTarget(
        entity: EntityInfo,
        targetSchemaName: string,
        targetViewName: string,
    ): string {
        const revokes = this.generateManagedPermissionRevokes(targetSchemaName, targetViewName);
        if (revokes.trim().length > 0) {
            return revokes;
        }
        const roles: string[] = [];
        for (const ep of entity.Permissions) {
            if (ep.RoleSQLName && ep.RoleSQLName.length > 0 && !roles.includes(ep.RoleSQLName)) {
                roles.push(ep.RoleSQLName);
            }
        }
        if (roles.length === 0) {
            return '';
        }
        return `\nREVOKE SELECT ON [${targetSchemaName}].[${targetViewName}] FROM ${roles.map((r) => `[${r}]`).join(', ')}`;
    }

    /** @inheritdoc */
    generateViewPermissions(entity: EntityInfo): string {
        return this.GenerateViewPermissionsForTarget(entity, entity.SchemaName, entity.BaseView);
    }

    /**
     * Generates `GRANT EXECUTE` SQL for a CRUD stored procedure, granting permission only
     * to roles whose `EntityPermission` record allows the specified CRUD operation type.
     * Produces a single comma-separated `GRANT EXECUTE ON ... TO [role1], [role2]` statement,
     * preceded by the managed-scope reconciliation REVOKEs (see generateManagedPermissionRevokes).
     */
    generateCRUDPermissions(entity: EntityInfo, routineName: string, type: CRUDType): string {
        const matchesCrud = (ep: EntityInfo['Permissions'][number]): boolean =>
            (type === 'Create' && ep.CanCreate) ||
            (type === 'Update' && ep.CanUpdate) ||
            (type === 'Delete' && ep.CanDelete);

        const deniedRoles = new Set<string>();
        for (const ep of entity.Permissions) {
            if (ep.RoleSQLName && ep.RoleSQLName.length > 0 && ep.IsDeny && matchesCrud(ep)) {
                deniedRoles.add(ep.RoleSQLName.toLowerCase());
            }
        }

        const grantedRoles: string[] = [];
        const seenRoles = new Set<string>();
        for (const ep of entity.Permissions) {
            if (ep.RoleSQLName && ep.RoleSQLName.length > 0) {
                if (!ep.IsDeny && matchesCrud(ep)) {
                    const key = ep.RoleSQLName.toLowerCase();
                    if (!deniedRoles.has(key) && !seenRoles.has(key)) {
                        seenRoles.add(key);
                        grantedRoles.push(`[${ep.RoleSQLName}]`);
                    }
                }
            } else {
                this.logAppTierOnlyRoleSkip(ep.Role);
            }
        }
        const sOutput = grantedRoles.length > 0
            ? `GRANT EXECUTE ON [${entity.SchemaName}].[${routineName}] TO ${grantedRoles.join(', ')}`
            : '';
        const revokes = this.generateManagedPermissionRevokes(entity.SchemaName, routineName);
        return revokes + (sOutput === '' ? '' : '\n') + sOutput;
    }

    /** @inheritdoc */
    generateFullTextSearchPermissions(entity: EntityInfo, functionName: string): string {
        let sOutput = '';
        for (const ep of entity.Permissions) {
            if (ep.CanRead) {
                if (ep.RoleSQLName && ep.RoleSQLName.length > 0) {
                    sOutput += (sOutput === '' ? `GRANT SELECT ON [${entity.SchemaName}].[${functionName}] TO ` : ', ') + `[${ep.RoleSQLName}]`;
                } else {
                    this.logAppTierOnlyRoleSkip(ep.Role);
                }
            }
        }
        const revokes = this.generateManagedPermissionRevokes(entity.SchemaName, functionName);
        return revokes + (sOutput === '' ? '' : '\n') + sOutput;
    }

    // ─── CASCADE DELETES ─────────────────────────────────────────────────

    /** @inheritdoc */
    generateSingleCascadeOperation(context: CascadeDeleteContext): string {
        const { parentEntity, relatedEntity, fkField, operation } = context;

        if (operation === 'update') {
            return this.generateCascadeCursorUpdate(parentEntity, relatedEntity, fkField);
        }
        return this.generateCascadeCursorDelete(parentEntity, relatedEntity, fkField);
    }

    /**
     * Generates cursor-based cascade DELETE SQL for SQL Server.
     * Uses a cursor to iterate related records and call the entity's spDelete for each.
     */
    private generateCascadeCursorDelete(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo): string {
        const qi = this.Dialect.QuoteIdentifier.bind(this.Dialect);
        const qs = this.Dialect.QuoteSchema.bind(this.Dialect);
        const parentKey = this.resolveCascadeParentKeyField(parentEntity, fkField);
        if (!parentKey) {
            const warning = this.unresolvedCascadeKeyComment(parentEntity, relatedEntity, fkField);
            LogWarning(`WARNING in ${this.getCRUDRoutineName(parentEntity, 'Delete')} generation: ${warning.trim()}`);
            return '\n' + warning;
        }
        const whereClause = `${qi(fkField.CodeName)} = @${parentKey.CodeName}`;
        const spName = this.getCRUDRoutineName(relatedEntity, 'Delete');
        const variablePrefix = `${relatedEntity.CodeName}_${fkField.CodeName}`;
        const pkComponents = this.buildPrimaryKeyComponents(relatedEntity, variablePrefix);
        const cursorName = `cascade_delete_${relatedEntity.CodeName}_${fkField.CodeName}_cursor`;

        return `
    -- Cascade delete from ${relatedEntity.BaseTable} using cursor to call ${spName}
    DECLARE ${pkComponents.varDeclarations}
    DECLARE ${cursorName} CURSOR FOR 
        SELECT ${pkComponents.selectFields}
        FROM ${qs(relatedEntity.SchemaName, relatedEntity.BaseTable)}
        WHERE ${whereClause}
    
    OPEN ${cursorName}
    FETCH NEXT FROM ${cursorName} INTO ${pkComponents.fetchInto}
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC ${qs(relatedEntity.SchemaName, spName)} ${pkComponents.routineParams}
        
        FETCH NEXT FROM ${cursorName} INTO ${pkComponents.fetchInto}
    END
    
    CLOSE ${cursorName}
    DEALLOCATE ${cursorName}`;
    }

    /**
     * Generates cursor-based cascade UPDATE SQL for SQL Server.
     * Used for nullable FK fields: iterates related records and calls spUpdate
     * to set the FK to NULL for each.
     */
    private generateCascadeCursorUpdate(parentEntity: EntityInfo, relatedEntity: EntityInfo, fkField: EntityFieldInfo): string {
        const qi = this.Dialect.QuoteIdentifier.bind(this.Dialect);
        const qs = this.Dialect.QuoteSchema.bind(this.Dialect);
        const parentKey = this.resolveCascadeParentKeyField(parentEntity, fkField);
        if (!parentKey) {
            const warning = this.unresolvedCascadeKeyComment(parentEntity, relatedEntity, fkField);
            LogWarning(`WARNING in ${this.getCRUDRoutineName(parentEntity, 'Delete')} generation: ${warning.trim()}`);
            return '\n' + warning;
        }
        const whereClause = `${qi(fkField.CodeName)} = @${parentKey.CodeName}`;
        const variablePrefix = `${relatedEntity.CodeName}_${fkField.CodeName}`;
        const spName = this.getCRUDRoutineName(relatedEntity, 'Update');
        const updateParams = this.buildUpdateCursorParameters(relatedEntity, fkField, variablePrefix);
        const cursorName = `cascade_update_${relatedEntity.CodeName}_${fkField.CodeName}_cursor`;

        return `
    -- Cascade update on ${relatedEntity.BaseTable} using cursor to call ${spName}
    ${updateParams.declarations}
    DECLARE ${cursorName} CURSOR FOR
        SELECT ${updateParams.selectFields}
        FROM ${qs(relatedEntity.SchemaName, relatedEntity.BaseTable)}
        WHERE ${whereClause}

    OPEN ${cursorName}
    FETCH NEXT FROM ${cursorName} INTO ${updateParams.fetchInto}

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @${variablePrefix}_${fkField.CodeName} = NULL

        -- Call the update SP for the related entity
        EXEC ${qs(relatedEntity.SchemaName, spName)} ${updateParams.allParams}

        FETCH NEXT FROM ${cursorName} INTO ${updateParams.fetchInto}
    END

    CLOSE ${cursorName}
    DEALLOCATE ${cursorName}`;
    }

    /**
     * Builds all the cursor parameters needed for a cascade UPDATE operation.
     * Includes primary key fields and all updateable fields, with proper
     * DECLARE statements, SELECT fields, FETCH INTO variables, and SP parameters.
     */
    private buildUpdateCursorParameters(entity: EntityInfo, fkField: EntityFieldInfo, prefix: string = ''): {
        declarations: string,
        selectFields: string,
        fetchInto: string,
        allParams: string
    } {
        const qi = this.Dialect.QuoteIdentifier.bind(this.Dialect);
        let declarations = '';
        let selectFields = '';
        let fetchInto = '';
        let allParams = '';

        const varPrefix = prefix || entity.CodeName;

        // First, handle primary keys with the entity-specific prefix
        const pkComponents = this.buildPrimaryKeyComponents(entity, varPrefix);

        // Add primary key declarations to the declarations string
        // Need to add DECLARE keyword since buildPrimaryKeyComponents doesn't include it
        declarations = pkComponents.varDeclarations.split(', ').map((decl: string) => `DECLARE ${decl}`).join('\n    ');

        selectFields = pkComponents.selectFields;
        fetchInto = pkComponents.fetchInto;
        allParams = pkComponents.routineParams;

        // Then, add all updateable fields with the same prefix
        const sortedFields = SortBySequenceAndCreatedAt(entity.Fields);
        for (const ef of sortedFields) {
            if (!ef.IsPrimaryKey && !ef.IsVirtual && ef.AllowUpdateAPI && !ef.AutoIncrement && !ef.IsSpecialDateField && !ef.IsSpecialUserAuditField) {
                if (declarations !== '')
                    declarations += '\n    ';
                declarations += `DECLARE @${varPrefix}_${ef.CodeName} ${ef.SQLFullType}`;

                if (selectFields !== '')
                    selectFields += ', ';
                selectFields += qi(ef.Name);

                if (fetchInto !== '')
                    fetchInto += ', ';
                fetchInto += `@${varPrefix}_${ef.CodeName}`;

                if (allParams !== '')
                    allParams += ', ';

                // Use the centralized buildExecParamForField() to generate EXEC
                // params. For the FK field being cleared, pass clearValue=true so
                // the tolerant update SP receives @FK_Clear = 1 and actually sets
                // the column to NULL (instead of treating NULL as "leave unchanged").
                const isFkBeingCleared = ef.Name === fkField.Name;
                const paramParts = this.buildExecParamForField(ef, `@${varPrefix}_${ef.CodeName}`, isFkBeingCleared);
                allParams += paramParts.join(', ');
            }
        }

        return { declarations, selectFields, fetchInto, allParams };
    }

    // ─── TIMESTAMP COLUMNS ───────────────────────────────────────────────

    /**
     * @inheritdoc
     * NOTE: Currently unused in production — timestamp columns are added individually via
     * ensureSpecialDateFieldExistsAndHasCorrectDefaultValue() → addColumnSQL(). This method
     * exists to satisfy the abstract contract. Uses the same defensive multi-step pattern as
     * addColumnSQL() to remain safe if ever called on tables with existing rows on SQL Azure.
     */
    generateTimestampColumns(schema: string, tableName: string): string {
        const createdAt = EntityInfo.CreatedAtFieldName;
        const updatedAt = EntityInfo.UpdatedAtFieldName;
        return [
            `ALTER TABLE [${schema}].[${tableName}] ADD [${createdAt}] DATETIMEOFFSET NULL, [${updatedAt}] DATETIMEOFFSET NULL`,
            `UPDATE [${schema}].[${tableName}] SET [${createdAt}] = GETUTCDATE(), [${updatedAt}] = GETUTCDATE() WHERE [${createdAt}] IS NULL`,
            `ALTER TABLE [${schema}].[${tableName}] ALTER COLUMN [${createdAt}] DATETIMEOFFSET NOT NULL`,
            `ALTER TABLE [${schema}].[${tableName}] ALTER COLUMN [${updatedAt}] DATETIMEOFFSET NOT NULL`,
            `ALTER TABLE [${schema}].[${tableName}] ADD CONSTRAINT [DF_${schema}_${CodeNameFromString(tableName)}_${createdAt}] DEFAULT GETUTCDATE() FOR [${createdAt}]`,
            `ALTER TABLE [${schema}].[${tableName}] ADD CONSTRAINT [DF_${schema}_${CodeNameFromString(tableName)}_${updatedAt}] DEFAULT GETUTCDATE() FOR [${updatedAt}]`,
        ].join(';\n');
    }

    // ─── PARAMETER / FIELD HELPERS ───────────────────────────────────────

    // ─── ROUTINE NAMING ──────────────────────────────────────────────────

    /** @inheritdoc */
    getRoutineNamesBySchemaSQL(schemas: string[]): string {
        if (schemas.length === 0) return '';
        const inList = schemas.map(s => `'${s.replace(/'/g, "''")}'`).join(', ');
        return `SELECT s.name AS schema_name, p.name AS routine_name
FROM sys.procedures p
INNER JOIN sys.schemas s ON s.schema_id = p.schema_id
WHERE s.name IN (${inList})`;
    }

    /** @inheritdoc */
    public override GetIndexNamesBySchemaSQL(schemas: string[]): string {
        if (schemas.length === 0) return '';
        const inList = schemas.map(s => `'${s.replace(/'/g, "''")}'`).join(', ');
        return `SELECT s.name AS schema_name,
       t.name AS table_name,
       i.name AS index_name,
       i.has_filter AS has_filter,
       i.is_disabled AS is_disabled,
       i.is_hypothetical AS is_hypothetical,
       CAST(ic.key_ordinal AS INT) AS key_ordinal,
       c.name AS column_name
FROM sys.indexes i
INNER JOIN sys.tables t ON t.object_id = i.object_id
INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
LEFT JOIN sys.index_columns ic
       ON ic.object_id = i.object_id
      AND ic.index_id = i.index_id
      AND ic.is_included_column = 0
      AND ic.key_ordinal > 0
LEFT JOIN sys.columns c
       ON c.object_id = ic.object_id
      AND c.column_id = ic.column_id
WHERE i.type > 0
  AND i.is_hypothetical = 0
  AND i.name IS NOT NULL
  AND s.name IN (${inList})
ORDER BY s.name, t.name, i.name, ic.key_ordinal`;
    }

    /** @inheritdoc */
    getCRUDRoutineName(entity: EntityInfo, type: CRUDType): string {
        switch (type) {
            case 'Create':
                return entity.spCreate && entity.spCreate.length > 0 ? entity.spCreate : 'spCreate' + entity.BaseTableCodeName;
            case 'Update':
                return entity.spUpdate && entity.spUpdate.length > 0 ? entity.spUpdate : 'spUpdate' + entity.BaseTableCodeName;
            case 'Delete':
                return entity.spDelete && entity.spDelete.length > 0 ? entity.spDelete : 'spDelete' + entity.BaseTableCodeName;
        }
    }

    // ─── SQL HEADERS ─────────────────────────────────────────────────────

    /** @inheritdoc */
    generateSQLFileHeader(entity: EntityInfo, itemName: string): string {
        return `-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: ${entity.Name}
-- Item: ${itemName}
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
`;
    }

    /** @inheritdoc */
    generateAllEntitiesSQLFileHeader(): string {
        return `-----------------------------------------------------------------
-- SQL Code Generation for Entities
--
-- This file contains the SQL code for the entities in the database
-- that are included in the API and have generated SQL elements like views and
-- stored procedures.
--
-- It is generated by the MemberJunction CodeGen tool.
-- It is not intended to be edited by hand.
-----------------------------------------------------------------
`;
    }

    // ─── UTILITY ─────────────────────────────────────────────────────────

    /**
     * Formats a column default for embedding in generated SQL. The value is classified by
     * {@link ClassifySQLServerDefaultValue}: literals keep the long-standing quoting rule
     * (`needsQuotes`), inline-safe functions such as `GETUTCDATE()` are emitted verbatim, a
     * bare `NEWSEQUENTIALID()` becomes `NEWID()` (it is legal only in a DEFAULT constraint), and
     * expressions are emitted verbatim rather than string-quoted. Returns `'NULL'` for empty or
     * whitespace-only inputs.
     */
    formatDefaultValue(defaultValue: string, needsQuotes: boolean): string {
        return ClassifySQLServerDefaultValue(defaultValue, needsQuotes).SQL;
    }

    /**
     * An expression default (`NEXT VALUE FOR`, string concatenation, most function calls) is
     * resolved into its parameter before the INSERT: T-SQL rejects `NEXT VALUE FOR` inside the
     * `ISNULL`/`CASE` wrap the value list otherwise uses (#4000).
     */
    protected override isPreInsertDefault(ef: EntityFieldInfo): boolean {
        return ClassifySQLServerDefaultValue(ef.DefaultValue, ef.NeedsQuotes).Kind === 'Expression';
    }

    /**
     * Emits `IF @P IS NULL SET @P = <expr>;` for every create-routine parameter whose default is an
     * expression. Mirrors the value-list branches of {@link GenerateInsertFieldString}: a NOT NULL
     * uniqueidentifier also treats the empty GUID as "not supplied", and a nullable column skips the
     * default when the caller set its `_Clear` companion.
     */
    override GeneratePreInsertDefaultAssignments(entity: EntityInfo): string {
        const lines: string[] = [];
        for (const ef of entity.Fields) {
            if (ef.IsPrimaryKey || ef.IsVirtual || ef.IsComputed || !ef.AllowUpdateAPI || ef.AutoIncrement || ef.IsSpecialDateField || ef.IsSpecialUserAuditField) {
                continue;
            }
            if (!ef.HasDefaultValue || !this.isPreInsertDefault(ef)) {
                continue;
            }
            const param = `@${ef.CodeName}`;
            const expr = this.formatDefaultValue(ef.DefaultValue, ef.NeedsQuotes);
            let condition = `${param} IS NULL`;
            if (!ef.AllowsNull && ef.IsUniqueIdentifier) {
                condition = `(${param} IS NULL OR ${param} = ${this.Dialect.EmptyUUIDLiteral()})`;
            } else if (ef.AllowsNull && this.needsClearCompanion(ef)) {
                condition = `${param} IS NULL AND ISNULL(@${ef.CodeName}_Clear, 0) = 0`;
            }
            lines.push(`IF ${condition} SET ${param} = ${expr};`);
        }
        return lines.join('\n    ');
    }

    /**
     * Builds the four SQL fragments needed to work with an entity's primary key columns
     * in cursor-based cascade operations:
     *
     * - `varDeclarations`: `@{prefix}{PK} TYPE` variable declarations for `DECLARE`.
     * - `selectFields`: Bracketed column names for the cursor `SELECT`.
     * - `fetchInto`: `@{prefix}{PK}` variable references for `FETCH INTO`.
     * - `routineParams`: Named parameter assignments (`@PK = @{prefix}{PK}`) for `EXEC`.
     *
     * Supports composite primary keys by iterating all PK fields. The optional `prefix`
     * defaults to `'Related'` to avoid variable name collisions in nested cursor blocks.
     */
    buildPrimaryKeyComponents(entity: EntityInfo, prefix?: string): {
        varDeclarations: string;
        selectFields: string;
        fetchInto: string;
        routineParams: string;
    } {
        let varDeclarations = '';
        let selectFields = '';
        let fetchInto = '';
        let routineParams = '';

        const varPrefix = prefix || 'Related';

        for (const pk of entity.PrimaryKeys) {
            if (varDeclarations !== '') varDeclarations += ', ';
            varDeclarations += `@${varPrefix}${pk.CodeName} ${pk.SQLFullType}`;

            if (selectFields !== '') selectFields += ', ';
            selectFields += `[${pk.Name}]`;

            if (fetchInto !== '') fetchInto += ', ';
            fetchInto += `@${varPrefix}${pk.CodeName}`;

            if (routineParams !== '') routineParams += ', ';
            routineParams += `@${pk.CodeName} = @${varPrefix}${pk.CodeName}`;
        }

        return { varDeclarations, selectFields, fetchInto, routineParams };
    }

    // ─── DATABASE INTROSPECTION ──────────────────────────────────────────

    /** @inheritdoc */
    getViewDefinitionSQL(schema: string, viewName: string): string {
        return `SELECT OBJECT_DEFINITION(OBJECT_ID('[${schema}].[${viewName}]')) AS ViewDefinition`;
    }

    /**
     * Returns a SQL query that retrieves the primary key index name for a table by joining
     * `sys.indexes`, `sys.objects`, and `sys.key_constraints` and filtering on constraint
     * type `'PK'`. The result column is named `IndexName` as expected by the orchestrator.
     */
    getPrimaryKeyIndexNameSQL(schema: string, tableName: string): string {
        return `SELECT
        i.name AS IndexName
    FROM
        sys.indexes i
    INNER JOIN
        sys.objects o ON i.object_id = o.object_id
    INNER JOIN
        sys.key_constraints kc ON i.object_id = kc.parent_object_id AND
        i.index_id = kc.unique_index_id
    WHERE
        o.name = '${tableName}' AND
        o.schema_id = SCHEMA_ID('${schema}') AND
        kc.type = 'PK'`;
    }

    /**
     * Returns a SQL query that checks whether a column participates in a composite (multi-column)
     * unique constraint. Queries `sys.indexes`, `sys.index_columns`, and `sys.columns` to find
     * non-primary-key unique indexes that include the specified column AND have more than one
     * column. Returns rows if the column is part of such a constraint; the orchestrator checks
     * `recordset.length > 0`.
     */
    getCompositeUniqueConstraintCheckSQL(schema: string, tableName: string, columnName: string): string {
        return `SELECT i.index_id
            FROM sys.indexes i
            INNER JOIN sys.tables t ON i.object_id = t.object_id
            INNER JOIN sys.schemas s ON t.schema_id = s.schema_id
            WHERE i.is_unique = 1
              AND i.is_primary_key = 0
              AND s.name = '${schema}'
              AND t.name = '${tableName}'
              AND EXISTS (
                  SELECT 1
                  FROM sys.index_columns ic
                  INNER JOIN sys.columns c ON ic.object_id = c.object_id AND c.column_id = ic.column_id
                  WHERE ic.object_id = i.object_id
                    AND ic.index_id = i.index_id
                    AND c.name = '${columnName}'
              )
              AND (SELECT COUNT(*)
                   FROM sys.index_columns ic2
                   WHERE ic2.object_id = i.object_id
                     AND ic2.index_id = i.index_id) > 1`;
    }

    /** @inheritdoc */
    public override GetUniqueIndexMembershipSQL(schema: string, tableName: string, columnName: string): string | null {
        return `SELECT ic.is_included_column AS IsIncludedColumn,
                (SELECT COUNT(*)
                   FROM sys.index_columns k
                  WHERE k.object_id = i.object_id
                    AND k.index_id = i.index_id
                    AND k.is_included_column = 0) AS KeyColumnCount
            FROM sys.indexes i
            INNER JOIN sys.tables t ON t.object_id = i.object_id
            INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
            INNER JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
            INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
            WHERE i.is_unique = 1
              AND i.is_primary_key = 0
              AND s.name = '${EscapeSQLString(schema)}'
              AND t.name = '${EscapeSQLString(tableName)}'
              AND c.name = '${EscapeSQLString(columnName)}'`;
    }

    /** @inheritdoc */
    getForeignKeyIndexExistsSQL(schema: string, tableName: string, indexName: string): string {
        return `SELECT 1
    FROM sys.indexes
    WHERE name = '${indexName}'
    AND object_id = OBJECT_ID('[${schema}].[${tableName}]')`;
    }

    // ─── METADATA MANAGEMENT: STORED PROCEDURE CALLS ─────────────────

    /**
     * Builds a SQL Server `EXEC` statement for invoking a stored procedure. When `paramNames`
     * are provided, generates named parameter syntax (`@ParamName=value`); otherwise uses
     * positional parameter values. Returns just `EXEC [schema].[routine]` if no params.
     */
    callRoutineSQL(schema: string, routineName: string, params: string[], paramNames?: string[], _discardResult?: boolean): string {
        // `_discardResult` is a PostgreSQL concern only — `EXEC` neither returns a result set the
        // caller must consume nor cares whether one is produced.
        const qualifiedName = `[${schema}].[${routineName}]`;
        if (!params || params.length === 0) {
            return `EXEC ${qualifiedName}`;
        }
        const paramParts = params.map((val, i) => {
            if (paramNames && paramNames[i]) {
                return `@${paramNames[i]}=${val}`;
            }
            return val;
        });
        return `EXEC ${qualifiedName} ${paramParts.join(', ')}`;
    }

    // ─── METADATA MANAGEMENT: CONDITIONAL INSERT ─────────────────────

    /** @inheritdoc */
    conditionalInsertSQL(checkQuery: string, insertSQL: string): string {
        return `IF NOT EXISTS (\n      ${checkQuery}\n   )\n   BEGIN\n      ${insertSQL}\n   END`;
    }

    /** @inheritdoc */
    wrapInsertWithConflictGuard(conflictCheckSQL: string): { prefix: string; suffix: string } {
        return {
            prefix: `IF NOT EXISTS (${conflictCheckSQL}) BEGIN`,
            suffix: `END`
        };
    }

    // ─── METADATA MANAGEMENT: DDL OPERATIONS ─────────────────────────

    /**
     * Appends `COLLATE SQL_Latin1_General_CP1_CI_AS` to SQL Server character-family column types
     * (`NVARCHAR`, `VARCHAR`, `NCHAR`, `CHAR`) that do not already declare a `COLLATE` clause, so
     * CodeGen-emitted DDL matches the baseline and the `migration-string-collation` standard (MJ#6111).
     */
    private static appendDefaultStringCollation(dataType: string): string {
        const trimmed = dataType.trim();
        if (!trimmed || /\bCOLLATE\b/i.test(trimmed)) {
            return dataType;
        }
        if (/^\[?(?:N?VARCHAR|N?CHAR)\]?(?![\w])/i.test(trimmed)) {
            return `${trimmed} COLLATE ${SQLServerCodeGenProvider.DEFAULT_STRING_COLLATION}`;
        }
        return dataType;
    }

    /** @inheritdoc */
    addColumnSQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean, defaultExpression?: string): string {
        const typedDataType = SQLServerCodeGenProvider.appendDefaultStringCollation(dataType);
        const nullClause = nullable ? 'NULL' : 'NOT NULL';
        const defaultClause = defaultExpression ? ` DEFAULT ${defaultExpression}` : '';

        if (!nullable && defaultExpression && dataType.toUpperCase() === 'DATETIMEOFFSET') {
            // SQL Azure evaluates DEFAULT through a sql_variant intermediate when backfilling
            // existing rows during ALTER TABLE ADD ... NOT NULL DEFAULT. Implicit conversion from
            // sql_variant to datetimeoffset is not allowed, causing the operation to fail.
            // The defensive workaround (add NULL → UPDATE → ALTER NOT NULL → ADD CONSTRAINT)
            // works on both Azure and regular SQL Server, so we always use it for DATETIMEOFFSET
            // to ensure CodeGen output is portable across environments.
            const constraintName = `DF_${schema}_${CodeNameFromString(tableName)}_${columnName}`;
            return [
                `ALTER TABLE [${schema}].[${tableName}] ADD [${columnName}] ${typedDataType} NULL`,
                `UPDATE [${schema}].[${tableName}] SET [${columnName}] = ${defaultExpression} WHERE [${columnName}] IS NULL`,
                `ALTER TABLE [${schema}].[${tableName}] ALTER COLUMN [${columnName}] ${typedDataType} NOT NULL`,
                `ALTER TABLE [${schema}].[${tableName}] ADD CONSTRAINT [${constraintName}] DEFAULT ${defaultExpression} FOR [${columnName}]`,
            ].join(';\n');
        }

        return `ALTER TABLE [${schema}].[${tableName}] ADD [${columnName}] ${typedDataType} ${nullClause}${defaultClause}`;
    }

    /** @inheritdoc */
    alterColumnTypeAndNullabilitySQL(schema: string, tableName: string, columnName: string, dataType: string, nullable: boolean): string {
        const typedDataType = SQLServerCodeGenProvider.appendDefaultStringCollation(dataType);
        const nullClause = nullable ? 'NULL' : 'NOT NULL';
        return `ALTER TABLE [${schema}].[${tableName}] ALTER COLUMN [${columnName}] ${typedDataType} ${nullClause}`;
    }

    /** @inheritdoc */
    addDefaultConstraintSQL(schema: string, tableName: string, columnName: string, defaultExpression: string): string {
        const constraintName = BuildBoundedConstraintName(
            `DF_${schema}`,
            tableName,
            columnName,
            SQLServerCodeGenProvider.MAX_IDENTIFIER_LENGTH
        );
        return `ALTER TABLE [${schema}].[${tableName}] ADD CONSTRAINT [${constraintName}] DEFAULT ${defaultExpression} FOR [${columnName}]`;
    }

    /**
     * Generates SQL to dynamically find and drop the default constraint on a column.
     * Unlike PostgreSQL's simple `ALTER COLUMN DROP DEFAULT`, SQL Server requires looking
     * up the constraint name from `sys.default_constraints` joined through `sys.tables`,
     * `sys.schemas`, and `sys.columns`, then executing a dynamic `ALTER TABLE DROP CONSTRAINT`
     * via `EXEC()`. The generated SQL is safe to run even if no default constraint exists
     * (guarded by `IF @constraintName IS NOT NULL`).
     */
    dropDefaultConstraintSQL(schema: string, tableName: string, columnName: string): string {
        return `DECLARE @constraintName NVARCHAR(255);

SELECT @constraintName = d.name
FROM sys.tables t
JOIN sys.schemas s ON t.schema_id = s.schema_id
JOIN sys.columns c ON t.object_id = c.object_id
JOIN sys.default_constraints d ON c.default_object_id = d.object_id
WHERE s.name = '${schema}'
AND t.name = '${tableName}'
AND c.name = '${columnName}';

IF @constraintName IS NOT NULL
BEGIN
    EXEC('ALTER TABLE [${schema}].[${tableName}] DROP CONSTRAINT ' + @constraintName);
END`;
    }

    /** @inheritdoc */
    dropObjectSQL(objectType: 'VIEW' | 'PROCEDURE' | 'FUNCTION', schema: string, name: string): string {
        const typeCode = objectType === 'PROCEDURE' ? 'P' : objectType === 'VIEW' ? 'V' : 'FN';
        return `IF OBJECT_ID('[${schema}].[${name}]', '${typeCode}') IS NOT NULL\n    DROP ${objectType} [${schema}].[${name}]`;
    }

    // ─── METADATA MANAGEMENT: VIEW INTROSPECTION ─────────────────────

    /** @inheritdoc */
    getViewExistsSQL(): string {
        return `SELECT 1 FROM INFORMATION_SCHEMA.VIEWS WHERE TABLE_NAME = @ViewName AND TABLE_SCHEMA = @SchemaName`;
    }

    /**
     * Returns a SQL query that retrieves column metadata for a view by joining `sys.columns`,
     * `sys.types`, `sys.views`, and `sys.schemas`. Returns columns named `FieldName`, `Type`,
     * `Length`, `Precision`, `Scale`, and `AllowsNull`, ordered by `column_id` to preserve
     * the original column definition order.
     */
    getViewColumnsSQL(schema: string, viewName: string): string {
        return `SELECT
    c.name AS FieldName,
    t.name AS Type,
    c.max_length AS Length,
    c.precision AS Precision,
    c.scale AS Scale,
    c.is_nullable AS AllowsNull
FROM
    sys.columns c
INNER JOIN
    sys.types t ON c.user_type_id = t.user_type_id
INNER JOIN
    sys.views v ON c.object_id = v.object_id
INNER JOIN
    sys.schemas s ON v.schema_id = s.schema_id
WHERE
    s.name = '${schema}'
    AND v.name = '${viewName}'
ORDER BY
    c.column_id`;
    }

    // ─── METADATA MANAGEMENT: TYPE SYSTEM ────────────────────────────

    /** @inheritdoc */
    get TimestampType(): string {
        return 'DATETIMEOFFSET';
    }

    /** @inheritdoc */
    compareDataTypes(reported: string, expected: string): boolean {
        return reported.trim().toLowerCase() === expected.trim().toLowerCase();
    }

    // ─── METADATA MANAGEMENT: PLATFORM CONFIGURATION ─────────────────

    /** @inheritdoc */
    getSystemSchemasToExclude(): string[] {
        return [];
    }

    /** @inheritdoc */
    get NeedsViewRefresh(): boolean {
        return true;
    }

    /** @inheritdoc */
    generateViewRefreshSQL(schema: string, viewName: string): string {
        return `EXEC sp_refreshview '${schema}.${viewName}';`;
    }

    /** @inheritdoc */
    override getViewDependenciesSQL(schema: string, viewName: string): string {
        const escapedSchema = EscapeSQLString(schema);
        const escapedView = EscapeSQLString(viewName);
        return `SELECT
    COALESCE(OBJECT_SCHEMA_NAME(d.referenced_id), d.referenced_schema_name, '${escapedSchema}') AS ReferencedSchema,
    COALESCE(OBJECT_NAME(d.referenced_id), d.referenced_entity_name) AS ReferencedObject,
    COALESCE(o.type_desc, 'UNKNOWN') AS ReferencedType
FROM sys.sql_expression_dependencies d
LEFT JOIN sys.objects o ON o.object_id = d.referenced_id
WHERE d.referencing_id = OBJECT_ID('[${escapedSchema}].[${escapedView}]')`;
    }

    /** @inheritdoc */
    generateIfViewExistsSQL(schema: string, viewName: string, innerSQL: string): string {
        // sp_executesql rather than the statements inline: the guarded body includes GRANT, and
        // routing everything through one dynamic-SQL call keeps the emitted shape uniform no matter
        // which statement types a caller passes. Doubling single quotes escapes the N'...' literal.
        // BEGIN/END rather than a bare single-statement IF: callers concatenate these into a script
        // with no separator between entries, and an explicit block makes it impossible for whatever
        // follows to read as the guarded statement. Trailing newline for the same reason.
        const escaped = innerSQL.replace(/'/g, "''");
        return `IF OBJECT_ID('[${schema}].[${viewName}]', 'V') IS NOT NULL\nBEGIN\n    EXEC sp_executesql N'${escaped}';\nEND\n`;
    }

    /** @inheritdoc */
    generateViewTestQuerySQL(schema: string, viewName: string): string {
        return `SELECT TOP 1 * FROM [${schema}].[${viewName}]`;
    }

    /** @inheritdoc */
    get NeedsVirtualFieldNullabilityFix(): boolean {
        return false;
    }

    // ─── METADATA MANAGEMENT: SQL QUOTING ────────────────────────────

    /** @inheritdoc */
    quoteSQLForExecution(sql: string): string {
        return sql;
    }

    // ─── METADATA MANAGEMENT: DEFAULT VALUE PARSING ──────────────────

    /**
     * Parses a raw SQL Server column default value from the system catalog into a clean form.
     * SQL Server wraps defaults in parentheses (e.g., `(getdate())`, `((1))`, `(N'foo')`),
     * so this method applies three successive stripping passes:
     *
     * 1. Strips one layer of wrapping parentheses.
     * 2. Strips the `N'...'` Unicode string prefix.
     * 3. Strips surrounding single quotes from plain string literals.
     *
     * Returns `null` if the input is null or undefined.
     */
    parseColumnDefaultValue(sqlDefaultValue: string): string | null {
        if (sqlDefaultValue === null || sqlDefaultValue === undefined) {
            return null;
        }
        let result = this.stripWrappingParentheses(sqlDefaultValue);
        result = this.stripNPrefixQuotes(result);
        result = this.stripSingleQuotes(result);
        return result;
    }

    /**
     * Strips wrapping parentheses from a SQL Server default value.
     * Example: `(getdate())` becomes `getdate()`, `((1))` becomes `(1)`.
     */
    private stripWrappingParentheses(value: string): string {
        if (value.startsWith('(') && value.endsWith(')')) {
            return value.substring(1, value.length - 1);
        }
        return value;
    }

    /**
     * Strips the N'' prefix from a SQL Server Unicode string literal.
     * Example: `N'SomeValue'` becomes `SomeValue`.
     */
    private stripNPrefixQuotes(value: string): string {
        if (value.toUpperCase().startsWith("N'") && value.endsWith("'")) {
            return value.substring(2, value.length - 1);
        }
        return value;
    }

    /**
     * Strips surrounding single quotes from a value.
     * Example: `'SomeValue'` becomes `SomeValue`.
     */
    private stripSingleQuotes(value: string): string {
        if (value.startsWith("'") && value.endsWith("'")) {
            return value.substring(1, value.length - 1);
        }
        return value;
    }

    // ─── METADATA MANAGEMENT: COMPLEX SQL GENERATION ─────────────────

    /**
     * Generates the full SQL query to retrieve entity fields that exist in the database schema
     * but are not yet registered in MJ metadata. The query is assembled from three parts:
     *
     * 1. **Temp table materialization**: Copies `vwForeignKeys`, `vwTablePrimaryKeys`, and
     *    `vwTableUniqueKeys` into temp tables so SQL Server can build real statistics instead
     *    of expanding nested view-on-view joins with bad cardinality estimates.
     * 2. **Main CTE query**: Uses `MaxSequences` CTE to calculate proper field ordering and
     *    `NumberedRows` CTE to deduplicate results, joining against the temp tables for FK,
     *    PK, and unique key detection.
     * 3. **Cleanup**: Drops the temp tables.
     */
    getPendingEntityFieldsSQL(mjCoreSchema: string, entityIDs?: string[], excludeSchemas?: string[]): string {
        return this.buildPendingFieldsTempTables(mjCoreSchema) +
            this.buildPendingFieldsMainQuery(mjCoreSchema, entityIDs, excludeSchemas) +
            this.buildPendingFieldsCleanup();
    }

    /**
     * Builds the temp table materialization statements for the pending entity fields query.
     * Materializes system DMV views into temp tables for optimal SQL Server query plan statistics.
     */
    private buildPendingFieldsTempTables(schema: string): string {
        return `
-- Materialize system DMV views into temp tables so SQL Server gets real statistics
-- instead of expanding nested view-on-view joins with bad cardinality estimates
-- Drop first in case a prior run on this connection left them behind
IF OBJECT_ID('tempdb..#__mj__CodeGen__vwForeignKeys') IS NOT NULL DROP TABLE #__mj__CodeGen__vwForeignKeys;
IF OBJECT_ID('tempdb..#__mj__CodeGen__vwTablePrimaryKeys') IS NOT NULL DROP TABLE #__mj__CodeGen__vwTablePrimaryKeys;
IF OBJECT_ID('tempdb..#__mj__CodeGen__vwTableUniqueKeys') IS NOT NULL DROP TABLE #__mj__CodeGen__vwTableUniqueKeys;

SELECT FK_NAME, [column], [table], [schema_name], referenced_table, referenced_column, [referenced_schema]
INTO #__mj__CodeGen__vwForeignKeys
FROM [${schema}].[vwForeignKeys];

-- KeyColumnCount: a column of a composite primary key is not unique on its own (#4536)
SELECT TableName, ColumnName, SchemaName,
       COUNT(*) OVER (PARTITION BY SchemaName, TableName) AS KeyColumnCount
INTO #__mj__CodeGen__vwTablePrimaryKeys
FROM [${schema}].[vwTablePrimaryKeys];

-- Only columns that are, alone, the key of an unfiltered unique index or constraint (#4536).
-- Composite unique keys are recorded as key sets in EntityUniqueKey, not on their columns.
SELECT DISTINCT TableName, ColumnName, SchemaName
INTO #__mj__CodeGen__vwTableUniqueKeys
FROM [${schema}].[vwTableUniqueKeys]
WHERE KeyColumnCount = 1
  AND IsFiltered = 0;

-- A column of a multi-column foreign key is a usable single-column reference only when the column
-- it references is unique on its own. Joined alone, any other component matches many referenced
-- rows and the base view's label join multiplies rows, so it gets no related entity.
DELETE fk
FROM #__mj__CodeGen__vwForeignKeys fk
WHERE EXISTS (
          SELECT 1 FROM #__mj__CodeGen__vwForeignKeys sibling
          WHERE sibling.FK_NAME = fk.FK_NAME AND sibling.[schema_name] = fk.[schema_name]
            AND sibling.[table] = fk.[table] AND sibling.[column] <> fk.[column]
      )
  AND NOT EXISTS (
          SELECT 1 FROM #__mj__CodeGen__vwTablePrimaryKeys pk
          WHERE pk.SchemaName = fk.referenced_schema AND pk.TableName = fk.referenced_table
            AND pk.ColumnName = fk.referenced_column AND pk.KeyColumnCount = 1
      )
  AND NOT EXISTS (
          SELECT 1 FROM #__mj__CodeGen__vwTableUniqueKeys uk
          WHERE uk.SchemaName = fk.referenced_schema AND uk.TableName = fk.referenced_table
            AND uk.ColumnName = fk.referenced_column
      );
`;
    }

    /**
     * Builds the main CTE query for finding pending entity fields.
     * Uses MaxSequences CTE to calculate proper field ordering and NumberedRows
     * CTE to deduplicate results.
     */
    private buildPendingFieldsMainQuery(schema: string, entityIDs?: string[], excludeSchemas?: string[]): string {
        // When scoped, narrow the scan to specific entities. SQL injection isn't a concern
        // here — entityIDs are MJ-internal UUIDs from the metadata cache, not user input —
        // but we quote each ID anyway for SQL Server's UUID literal syntax.
        const scopeFilter = entityIDs && entityIDs.length > 0
            ? `AND sf.EntityID IN (${entityIDs.map(id => `'${id}'`).join(',')})`
            : '';
        // includeSchemas is compiled into excludeSchemas before this query runs. Without this
        // filter, Pass 1 (unscoped entityIDs) inserts pending fields for EVERY schema in the
        // database — e.g. a Forms CodeGen run emitted Common Activity Files EntityField rows.
        // M9: Use the shared dialect-aware predicate so wildcard patterns (e.g. `APP_%`) and
        // literal `_` / `[` escaping match every other CodeGen phase.
        const schemaFilter = BuildExcludeSchemasSQLPredicate('e.SchemaName', excludeSchemas, false).trimStart();
        return `WITH MaxSequences AS (
   SELECT
      EntityID,
      ISNULL(MAX(Sequence), 0) AS MaxSequence
   FROM
      [${schema}].[EntityField]
   GROUP BY
      EntityID
),
NumberedRows AS (
   SELECT
      sf.EntityID,
      ISNULL(ms.MaxSequence, 0) + 100000 + sf.Sequence AS Sequence,
      -- The RAW schema ordinal. The INSERT emitter uses it for DefaultInView only; the emitted
      -- Sequence is an apply-time MAX()+1 subquery. (Sequence above is only this query's ORDER BY
      -- key — never inserted — and the renumber pass overwrites every row from the schema.)
      sf.Sequence AS SourceOrdinal,
      sf.FieldName,
      sf.Description,
      sf.Type,
      sf.Length,
      sf.Precision,
      sf.Scale,
      sf.AllowsNull,
      sf.DefaultValue,
      sf.AutoIncrement,
      IIF(sf.IsVirtual = 1 OR sf.IsComputed = 1, 0, IIF(sf.FieldName = '${EntityInfo.CreatedAtFieldName}' OR
                                   sf.FieldName = '${EntityInfo.UpdatedAtFieldName}' OR
                                   sf.FieldName = '${EntityInfo.DeletedAtFieldName}' OR
                                   sf.FieldName = '${EntityInfo.CreatedByUserIDFieldName}' OR
                                   sf.FieldName = '${EntityInfo.UpdatedByUserIDFieldName}' OR
                                   pk.ColumnName IS NOT NULL, 0, 1)) AllowUpdateAPI,
      sf.IsVirtual,
      sf.IsComputed,
      e.RelationshipDefaultDisplayType,
      e.Name EntityName,
      re.ID RelatedEntityID,
      fk.referenced_column RelatedEntityFieldName,
      IIF(sf.FieldName = 'Name', 1, 0) IsNameField,
      IsPrimaryKey = CASE WHEN pk.ColumnName IS NOT NULL THEN 1 ELSE 0 END,
      IsUnique = CASE
            WHEN pk.ColumnName IS NOT NULL AND pk.KeyColumnCount = 1 THEN 1
            WHEN uk.ColumnName IS NOT NULL THEN 1
            ELSE 0
         END,
      ROW_NUMBER() OVER (PARTITION BY sf.EntityID, sf.FieldName ORDER BY (SELECT NULL)) AS rn
   FROM
      [${schema}].[vwSQLColumnsAndEntityFields] sf
   LEFT OUTER JOIN
      MaxSequences ms ON sf.EntityID = ms.EntityID
   LEFT OUTER JOIN
      [${schema}].[Entity] e ON sf.EntityID = e.ID
   LEFT OUTER JOIN
      #__mj__CodeGen__vwForeignKeys fk
      ON sf.FieldName = fk.[column] AND e.BaseTable = fk.[table] AND e.SchemaName = fk.[schema_name]
   LEFT OUTER JOIN
      [${schema}].[Entity] re ON re.BaseTable = fk.referenced_table AND re.SchemaName = fk.[referenced_schema]
   LEFT OUTER JOIN
      #__mj__CodeGen__vwTablePrimaryKeys pk
      ON e.BaseTable = pk.TableName AND sf.FieldName = pk.ColumnName AND e.SchemaName = pk.SchemaName
   LEFT OUTER JOIN
      #__mj__CodeGen__vwTableUniqueKeys uk
      ON e.BaseTable = uk.TableName AND sf.FieldName = uk.ColumnName AND e.SchemaName = uk.SchemaName
   WHERE
      EntityFieldID IS NULL
      ${scopeFilter}
      ${schemaFilter}
   )
   SELECT *
   FROM NumberedRows
   WHERE rn = 1
   ORDER BY EntityID, Sequence;
`;
    }

    /**
     * Builds the cleanup statements to drop temp tables after the pending fields query.
     */
    private buildPendingFieldsCleanup(): string {
        return `
DROP TABLE #__mj__CodeGen__vwForeignKeys;
DROP TABLE #__mj__CodeGen__vwTablePrimaryKeys;
DROP TABLE #__mj__CodeGen__vwTableUniqueKeys;
`;
    }

    /** @inheritdoc */
    getCheckConstraintsSchemaFilter(excludeSchemas: string[]): string {
        const predicate = BuildExcludeSchemasSQLPredicate('SchemaName', excludeSchemas, false);
        if (!predicate) {
            return '';
        }
        return ` WHERE ${predicate.replace(/^\s*AND\s+/i, '')}`;
    }

    /** @inheritdoc */
    getEntitiesWithMissingBaseTablesFilter(): string {
        return ` WHERE VirtualEntity=0`;
    }

    /** @inheritdoc */
    getFixVirtualFieldNullabilitySQL(_mjCoreSchema: string, _excludeSchemas?: string[]): string {
        return '';
    }

    // ─── METADATA MANAGEMENT: SQL FILE EXECUTION ─────────────────────

    /**
     * Executes a SQL file against SQL Server over the shared in-process mssql pool, one `GO`
     * batch at a time. Every batch runs even after one fails, so a single run reports the
     * complete set of broken objects; each failure is logged as an error naming the object the
     * batch acts on (`CREATE PROCEDURE [s].[spX]`, `GRANT ON [s].[vwX]`) and recorded in
     * {@link SQLObjectFailures}. Returns `false` when
     * any batch failed or the file could not be read, `true` otherwise. A failed batch used to be
     * logged as a warning with the file still reported as successful, which hid procedures that
     * had been dropped and never recreated (#4000).
     */
    async executeSQLFileViaShell(filePath: string): Promise<boolean> {
        let sql: string;
        try {
            sql = fs.readFileSync(filePath, 'utf-8');
        } catch (e) {
            logError(`[CodeGen] Failed to read SQL file ${filePath}: ${e instanceof Error ? e.message : e}`);
            return false;
        }
        if (!sql.trim()) return true;

        try {
            const pool = await MSSQLConnection();
            const failures: Array<{ Object: string; Message: string }> = [];
            for (const batch of SplitSQLServerBatches(sql)) {
                try {
                    await pool.request().query(batch);
                } catch (err) {
                    failures.push({
                        Object: DescribeSQLBatchObject(batch),
                        Message: err instanceof Error ? err.message : String(err),
                    });
                }
            }

            if (failures.length > 0) {
                this.sqlObjectFailures.push(...failures.map(f => ({ File: filePath, Object: f.Object, Message: f.Message })));
                const list = failures.map(f => `  - ${f.Object}: ${f.Message.substring(0, 400)}`).join('\n');
                logError(`[CodeGen] ${failures.length} SQL batch(es) failed in ${path.basename(filePath)}:\n${list}`);
                return false;
            }
            return true;
        } catch (e) {
            logError(`[CodeGen] Failed to execute SQL file ${filePath}: ${e instanceof Error ? e.message : e}`);
            return false;
        }
    }

    /** @inheritdoc */
    override NormalizeRoutineDefinitionForComparison(definition: string): string | null {
        return NormalizeSQLServerRoutineDefinition(definition);
    }

}
