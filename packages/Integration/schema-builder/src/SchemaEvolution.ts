/**
 * SchemaEvolution — diff engine for detecting changes between source and existing schema.
 * Compares source fields against existing table columns, produces incremental DDL.
 */
import { GetDialect } from '@memberjunction/sql-dialect';
import type {
    ColumnModification,
    DatabasePlatform,
    ExistingTableInfo,
    SchemaDiff,
    SoftFKEntry,
    SourceObjectInfo,
    TargetColumnConfig,
    TargetTableConfig,
} from './interfaces.js';
import {
    DDLGenerator,
    OrderSoftPrimaryKeyIndexColumns,
    STANDARD_COLUMN_DESCRIPTIONS,
    ValidateIdentifier,
    type StandardIntegrationColumnName,
} from './DDLGenerator.js';
import { TypeMapper } from './TypeMapper.js';

/**
 * Computes schema diffs and generates ALTER TABLE migration SQL.
 */
export class SchemaEvolution {
    private readonly DDL = new DDLGenerator();
    private readonly mapper = new TypeMapper();

    /**
     * Diff a source object against an existing target table.
     * Returns added, modified, and removed columns.
     */
    DiffSchema(
        source: SourceObjectInfo,
        targetConfig: TargetTableConfig,
        existing: ExistingTableInfo,
        platform: DatabasePlatform
    ): SchemaDiff {
        const existingNames = new Set(existing.Columns.map(c => c.Name.toLowerCase()));
        const sourceColMap = new Map(targetConfig.Columns.map(c => [c.TargetColumnName.toLowerCase(), c]));

        // Standard columns to ignore in the diff (managed by Schema Builder / CodeGen)
        const standardCols = new Set([
            'id', 'sourcerecordid', 'sourcejson', 'syncstatus', 'lastsyncedat',
            '__mj_createdat', '__mj_updatedat',
            ...Object.keys(STANDARD_COLUMN_DESCRIPTIONS).map(c => c.toLowerCase()),
        ]);

        const added: TargetColumnConfig[] = [];
        const modified: ColumnModification[] = [];
        const removed: string[] = [];
        const warnings: string[] = [];

        // Build set of PK column names — changes to existing ones are warned but not executed
        const pkNames = new Set(
            (targetConfig.PrimaryKeyFields ?? []).map(f => f.toLowerCase())
        );

        // Find added and modified columns
        for (const col of targetConfig.Columns) {
            const lowerName = col.TargetColumnName.toLowerCase();
            if (standardCols.has(lowerName)) continue;

            // PK columns: an existing one is never altered (a change only warns). A missing one is
            // added as nullable, because the rows already stored have no value for it. A sync cannot
            // match those rows to incoming records, so they must be cleared and the object fully re-synced.
            if (pkNames.has(lowerName)) {
                if (existingNames.has(lowerName)) {
                    const existingCol = existing.Columns.find(c => c.Name.toLowerCase() === lowerName);
                    // Only the type is compared: an added key column is nullable on purpose.
                    if (existingCol && this.hasColumnChanged(existingCol, { ...col, IsNullable: existingCol.IsNullable })) {
                        warnings.push(`PK column '${col.TargetColumnName}' type changed from ${existingCol.SqlType} to ${col.TargetSqlType} — skipped (requires manual constraint drop/recreate)`);
                    }
                } else {
                    added.push({ ...col, IsNullable: true });
                    warnings.push(`PK column '${col.TargetColumnName}' added to existing table ${targetConfig.SchemaName}.${targetConfig.TableName} as nullable — rows stored before this change have no value in it, so a sync cannot match them. Clear this object's rows and record maps, then run a full sync (6.2 and later do this automatically)`);
                }
                continue;
            }

            if (!existingNames.has(lowerName)) {
                added.push(col);
            } else {
                const existingCol = existing.Columns.find(c => c.Name.toLowerCase() === lowerName);
                if (existingCol && this.hasColumnChanged(existingCol, col)) {
                    const existingFamily = this.sqlTypeFamily(existingCol.SqlType);
                    const targetFamily = this.sqlTypeFamily(col.TargetSqlType);
                    if (existingFamily !== targetFamily) {
                        warnings.push(
                            `Column '${col.TargetColumnName}' type family changed from ${existingCol.SqlType} to ${col.TargetSqlType} — skipped on existing table to prevent data conversion errors or precision loss`
                        );
                        continue;
                    }
                    const typeWidens = this.isWideningTypeChange(existingCol.SqlType, col.TargetSqlType, existingFamily);
                    const nullabilityChanged = existingCol.IsNullable !== col.IsNullable;
                    if (!typeWidens && !nullabilityChanged) {
                        // Monotonic (widen-only) type evolution: never narrow a column type on an existing table.
                        warnings.push(
                            `Column '${col.TargetColumnName}' narrowed from ${existingCol.SqlType} to ${col.TargetSqlType} — skipped to preserve widen-only evolution`
                        );
                        continue;
                    }
                    modified.push({
                        ColumnName: col.TargetColumnName,
                        OldType: existingCol.SqlType,
                        NewType: typeWidens ? col.TargetSqlType : existingCol.SqlType,
                        OldNullable: existingCol.IsNullable,
                        NewNullable: col.IsNullable,
                    });
                }
            }
        }

        // Find removed columns (in existing but not in source config)
        for (const existingCol of existing.Columns) {
            const lowerName = existingCol.Name.toLowerCase();
            if (standardCols.has(lowerName)) continue;
            if (!sourceColMap.has(lowerName)) {
                removed.push(existingCol.Name);
            }
        }

        // Ensure the standard __mj_integration_* columns exist on EXISTING tables. The diff above
        // skips standard columns (they're in `standardCols`), so a table created before a standard
        // column was introduced would never get it. ALTER-add any that are missing — otherwise the
        // engine's writes to a missing column silently no-op (hasField guard).
        added.push(...this.ensureStandardColumns(existing, platform));

        // Enforce dialect row-size and column-count budgets on ALTER TABLE additions so shared-table
        // evolution across multiple instances cannot push a table over SQL Server's ~8060-byte limit.
        const { kept: cappedAdded, deferred: deferredColumns } = this.capAddedColumnsForRowSize(added, existing, targetConfig, platform, warnings);

        const addedIndexes = this.computeAddedIndexes(source, targetConfig, existing, modified);
        const droppedIndexes = this.computeDroppedIndexesForRekey(targetConfig, existing);

        return {
            AddedColumns: cappedAdded,
            ModifiedColumns: modified,
            RemovedColumns: removed,
            Warnings: warnings,
            AddedIndexes: addedIndexes,
            ...(droppedIndexes.length > 0 ? { DroppedIndexes: droppedIndexes } : {}),
            DeferredColumns: deferredColumns.length > 0 ? deferredColumns : undefined,
        };
    }

    /**
     * Returns true when existing and target primary key index column lists differ
     * (case-insensitive, order-sensitive after normalizing multi-instance column order).
     */
    private hasPrimaryKeyChanged(targetConfig: TargetTableConfig, existing: ExistingTableInfo): boolean {
        if (!existing.PrimaryKeyFields || existing.PrimaryKeyFields.length === 0) return false;
        const existingPKs = OrderSoftPrimaryKeyIndexColumns(existing.PrimaryKeyFields);
        const targetPKs = OrderSoftPrimaryKeyIndexColumns(targetConfig.PrimaryKeyFields ?? []);
        if (existingPKs.length !== targetPKs.length) return true;
        return existingPKs.some(
            (col, idx) => col.toLowerCase() !== (targetPKs[idx] ?? '').toLowerCase()
        );
    }

    /**
     * When a table's primary key changes, both the schema-builder PK index and CodeGen's soft-PK
     * index still reference the previous key column(s) and must be dropped so they can be rebuilt.
     */
    private computeDroppedIndexesForRekey(targetConfig: TargetTableConfig, existing: ExistingTableInfo): string[] {
        if (!this.hasPrimaryKeyChanged(targetConfig, existing)) return [];
        return [
            `IX_${targetConfig.SchemaName}_${targetConfig.TableName}_PK`,
            `IDX_AUTO_MJ_SOFTPK_${targetConfig.TableName}`,
        ];
    }

    private computeAddedIndexes(
        source: SourceObjectInfo,
        targetConfig: TargetTableConfig,
        existing: ExistingTableInfo,
        modified: ColumnModification[]
    ): Array<{ IndexName: string; Columns: string[] }> {
        const existingIndexSet = new Set((existing.Indexes ?? []).map(i => i.toLowerCase()));
        if (this.hasPrimaryKeyChanged(targetConfig, existing)) {
            existingIndexSet.delete(`ix_${targetConfig.SchemaName}_${targetConfig.TableName}_pk`.toLowerCase());
        }
        const existingColByName = new Map(existing.Columns.map(c => [c.Name.toLowerCase(), c]));
        const targetColByName = new Map(targetConfig.Columns.map(c => [c.TargetColumnName.toLowerCase(), c]));
        const indexedTuples = new Set<string>();
        const result: Array<{ IndexName: string; Columns: string[] }> = [];

        const isColumnIndexable = (colName: string): boolean => {
            const lower = colName.toLowerCase();
            const mod = modified.find(m => m.ColumnName.toLowerCase() === lower);
            if (mod) {
                return !/\(\s*max\s*\)|^(ntext|text)$/i.test(mod.NewType.trim());
            }
            const ex = existingColByName.get(lower);
            if (ex) {
                if (ex.MaxLength === -1) return false;
                return !/\(\s*max\s*\)|^(ntext|text)$/i.test(ex.SqlType.trim());
            }
            return targetColByName.has(lower);
        };

        const addCandidate = (indexName: string, columns: string[]): void => {
            if (columns.length === 0) return;
            const tupleKey = columns.map(c => c.toLowerCase()).join(',');
            if (indexedTuples.has(tupleKey)) return;
            if (existingIndexSet.has(indexName.toLowerCase())) return;
            if (!columns.every(isColumnIndexable)) return;
            indexedTuples.add(tupleKey);
            result.push({ IndexName: indexName, Columns: columns });
        };

        if (targetConfig.PrimaryKeyFields && targetConfig.PrimaryKeyFields.length > 0) {
            addCandidate(
                `IX_${targetConfig.SchemaName}_${targetConfig.TableName}_PK`,
                OrderSoftPrimaryKeyIndexColumns(targetConfig.PrimaryKeyFields)
            );
        }

        for (const fk of targetConfig.SoftForeignKeys ?? []) {
            addCandidate(
                `IX_${targetConfig.SchemaName}_${targetConfig.TableName}_FK_${fk.FieldName}`,
                [fk.FieldName]
            );
        }

        for (const cols of targetConfig.OrganicKeyFields ?? []) {
            if (cols.length > 0) {
                addCandidate(
                    `IX_${targetConfig.SchemaName}_${targetConfig.TableName}_OK_${cols.join('_')}`,
                    cols
                );
            }
        }

        for (const field of source.Fields ?? []) {
            if (field.IsUniqueKey && !field.IsPrimaryKey) {
                const targetCol = targetConfig.Columns.find(c => c.SourceFieldName === field.Name);
                if (targetCol) {
                    addCandidate(
                        `IX_${targetConfig.SchemaName}_${targetConfig.TableName}_OK_${targetCol.TargetColumnName}`,
                        [targetCol.TargetColumnName]
                    );
                }
            }
        }

        return result;
    }

    /**
     * Returns the standard __mj_integration_* columns MISSING from an existing mirror table,
     * as ALTER-ADD configs. New tables get these in CREATE TABLE (DDLGenerator.StandardColumns);
     * existing tables created before a column was added get it ALTER-ed in here.
     */
    private ensureStandardColumns(existing: ExistingTableInfo, platform: DatabasePlatform): TargetColumnConfig[] {
        const have = new Set(existing.Columns.map(c => c.Name.toLowerCase()));
        const isSql = platform === 'sqlserver';
        const std: Array<TargetColumnConfig & { TargetColumnName: StandardIntegrationColumnName }> = [
            { SourceFieldName: '__mj_integration_InstanceCode', TargetColumnName: '__mj_integration_InstanceCode', TargetSqlType: isSql ? 'NVARCHAR(50)' : 'VARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_SyncStatus', TargetColumnName: '__mj_integration_SyncStatus', TargetSqlType: isSql ? 'NVARCHAR(50)' : 'VARCHAR(50)', IsNullable: false, MaxLength: 50, Precision: null, Scale: null, DefaultValue: "'Active'" },
            { SourceFieldName: '__mj_integration_LastSyncedAt', TargetColumnName: '__mj_integration_LastSyncedAt', TargetSqlType: isSql ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_LastSyncedSnapshot', TargetColumnName: '__mj_integration_LastSyncedSnapshot', TargetSqlType: isSql ? 'NVARCHAR(MAX)' : 'TEXT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_SyncMessage', TargetColumnName: '__mj_integration_SyncMessage', TargetSqlType: isSql ? 'NVARCHAR(MAX)' : 'TEXT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_ContentHash', TargetColumnName: '__mj_integration_ContentHash', TargetSqlType: isSql ? 'NVARCHAR(64)' : 'VARCHAR(64)', IsNullable: true, MaxLength: 64, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_CustomOverflow', TargetColumnName: '__mj_integration_CustomOverflow', TargetSqlType: isSql ? 'NVARCHAR(MAX)' : 'TEXT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            // Per-record sync ledger (plan §2.5)
            { SourceFieldName: '__mj_integration_ExternalVersion', TargetColumnName: '__mj_integration_ExternalVersion', TargetSqlType: isSql ? 'NVARCHAR(255)' : 'VARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_LastSeenModifiedValue', TargetColumnName: '__mj_integration_LastSeenModifiedValue', TargetSqlType: isSql ? 'NVARCHAR(255)' : 'VARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_LastReconciledAt', TargetColumnName: '__mj_integration_LastReconciledAt', TargetSqlType: isSql ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_LastWriterDirection', TargetColumnName: '__mj_integration_LastWriterDirection', TargetSqlType: isSql ? 'NVARCHAR(10)' : 'VARCHAR(10)', IsNullable: true, MaxLength: 10, Precision: null, Scale: null, DefaultValue: null },
            { SourceFieldName: '__mj_integration_IsTombstoned', TargetColumnName: '__mj_integration_IsTombstoned', TargetSqlType: isSql ? 'BIT' : 'BOOLEAN', IsNullable: false, MaxLength: null, Precision: null, Scale: null, DefaultValue: isSql ? '0' : 'FALSE' },
            { SourceFieldName: '__mj_integration_DeletedDetectedAt', TargetColumnName: '__mj_integration_DeletedDetectedAt', TargetSqlType: isSql ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
        ];
        return std
            .map(c => ({ ...c, Description: STANDARD_COLUMN_DESCRIPTIONS[c.TargetColumnName] }))
            .filter(c => !have.has(c.TargetColumnName.toLowerCase()));
    }

    /**
     * Generate ALTER TABLE SQL for a schema diff.
     */
    GenerateEvolutionMigration(
        diff: SchemaDiff,
        schemaName: string,
        tableName: string,
        platform: DatabasePlatform
    ): string {
        const d = GetDialect(platform);
        const addedIndexes = diff.AddedIndexes ?? [];
        const indexedColSet = new Set(
            addedIndexes.flatMap(idx => idx.Columns.map(c => c.toLowerCase()))
        );
        const statements: string[] = [];

        for (const col of diff.AddedColumns) {
            let colToEmit = col;
            if (indexedColSet.has(col.TargetColumnName.toLowerCase())) {
                const capped = d.CapIndexableType(col.TargetSqlType);
                if (capped !== col.TargetSqlType) {
                    colToEmit = { ...col, TargetSqlType: capped };
                }
            }
            statements.push(this.DDL.GenerateAlterTableAddColumn(schemaName, tableName, colToEmit, platform));
        }

        const droppedIndexNames = new Set<string>();
        for (const idxName of diff.DroppedIndexes ?? []) {
            if (droppedIndexNames.has(idxName.toLowerCase())) continue;
            droppedIndexNames.add(idxName.toLowerCase());
            statements.push(d.DropIndexIfExists(schemaName, tableName, idxName));
        }

        for (const mod of diff.ModifiedColumns) {
            let modToEmit = mod;
            if (indexedColSet.has(mod.ColumnName.toLowerCase())) {
                for (const idx of addedIndexes) {
                    if (
                        idx.Columns.some(c => c.toLowerCase() === mod.ColumnName.toLowerCase()) &&
                        !droppedIndexNames.has(idx.IndexName.toLowerCase())
                    ) {
                        droppedIndexNames.add(idx.IndexName.toLowerCase());
                        statements.push(d.DropIndexIfExists(schemaName, tableName, idx.IndexName));
                    }
                }
                const capped = d.CapIndexableType(mod.NewType);
                if (capped !== mod.NewType) {
                    modToEmit = { ...mod, NewType: capped };
                }
            }
            if (platform === 'sqlserver') {
                statements.push(this.generateSqlServerDropDependentIndexes(schemaName, tableName, modToEmit.ColumnName));
            }
            statements.push(this.DDL.GenerateAlterTableAlterColumn(schemaName, tableName, modToEmit, platform));
        }

        for (const idx of addedIndexes) {
            ValidateIdentifier(schemaName, 'schema');
            ValidateIdentifier(tableName, 'table');
            idx.Columns.forEach(c => ValidateIdentifier(c, 'index column'));
            statements.push(
                d.CreateIndexIfAbsent({
                    schema: schemaName,
                    tableName,
                    indexName: idx.IndexName,
                    columns: idx.Columns,
                    unique: false,
                })
            );
        }

        for (const colName of diff.RemovedColumns) {
            statements.push(`-- DEPRECATED: Column [${colName}] no longer exists in source. Consider removing after grace period.`);
        }

        return statements.join('\n\n');
    }

    /**
     * Emits an idempotent T-SQL block that drops any non-primary-key, non-unique-constraint
     * index referencing the target column so SQL Server permits ALTER TABLE ALTER COLUMN.
     */
    private generateSqlServerDropDependentIndexes(schemaName: string, tableName: string, columnName: string): string {
        ValidateIdentifier(schemaName, 'schema');
        ValidateIdentifier(tableName, 'table');
        ValidateIdentifier(columnName, 'column');
        const safeVar = `@dropIdx_${`${tableName}_${columnName}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 110)}`;
        const escapedCol = columnName.replace(/'/g, "''");
        const qualifiedTable = `[${schemaName}].[${tableName}]`;
        return [
            `DECLARE ${safeVar} NVARCHAR(MAX) = N'';`,
            `SELECT ${safeVar} = ${safeVar} + N'DROP INDEX ' + QUOTENAME(i.name) + N' ON ${qualifiedTable}; '`,
            `FROM sys.indexes i`,
            `JOIN sys.index_columns ic ON i.object_id = ic.object_id AND i.index_id = ic.index_id`,
            `JOIN sys.columns c ON ic.object_id = c.object_id AND ic.column_id = c.column_id`,
            `WHERE i.object_id = OBJECT_ID(N'${qualifiedTable}')`,
            `  AND i.is_primary_key = 0`,
            `  AND i.is_unique_constraint = 0`,
            `  AND i.type > 0`,
            `  AND LOWER(c.name) = LOWER(N'${escapedCol}');`,
            `IF LEN(${safeVar}) > 0 EXEC sp_executesql ${safeVar};`,
        ].join('\n');
    }

    /**
     * Identify new soft FK entries from a diff (for added FK columns).
     */
    GenerateEvolutionSoftFKUpdates(
        diff: SchemaDiff,
        targetConfig: TargetTableConfig
    ): SoftFKEntry[] {
        // New FK entries come from added columns that have corresponding soft FK definitions
        const addedNames = new Set(diff.AddedColumns.map(c => c.TargetColumnName));
        return targetConfig.SoftForeignKeys.filter(fk => addedNames.has(fk.FieldName));
    }

    private hasColumnChanged(existing: { SqlType: string; IsNullable: boolean }, target: TargetColumnConfig): boolean {
        // Normalize types for comparison (case-insensitive, strip whitespace)
        const normalizedExisting = existing.SqlType.toLowerCase().replace(/\s+/g, '');
        const normalizedTarget = target.TargetSqlType.toLowerCase().replace(/\s+/g, '');

        if (normalizedExisting !== normalizedTarget) return true;
        if (existing.IsNullable !== target.IsNullable) return true;
        return false;
    }

    /**
     * Returns true only when `targetSqlType` strictly widens `existingSqlType` within the same
     * type family. Narrowing changes (e.g., NVARCHAR(500) → NVARCHAR(100), BIGINT → INT) return false.
     */
    private isWideningTypeChange(existingSqlType: string, targetSqlType: string, family: string): boolean {
        const normExisting = existingSqlType.toLowerCase().replace(/\s+/g, '');
        const normTarget = targetSqlType.toLowerCase().replace(/\s+/g, '');
        if (normExisting === normTarget) return false;

        if (family === 'string') {
            const existingLen = this.parseStringCapacity(normExisting);
            const targetLen = this.parseStringCapacity(normTarget);
            return targetLen > existingLen;
        }
        if (family === 'integer') {
            const rank = (t: string): number => {
                const base = t.split('(')[0];
                if (base === 'tinyint') return 1;
                if (base === 'smallint') return 2;
                if (base === 'int' || base === 'integer') return 3;
                if (base === 'bigint') return 4;
                return 0;
            };
            return rank(normTarget) > rank(normExisting);
        }
        if (family === 'float') {
            const rank = (t: string): number => {
                const base = t.split('(')[0];
                if (base === 'real') return 1;
                if (base === 'float' || base === 'double' || base === 'doubleprecision') return 2;
                return 0;
            };
            return rank(normTarget) > rank(normExisting);
        }
        if (family === 'decimal') {
            const parseDec = (t: string): { p: number; s: number } | null => {
                const m = t.match(/\((\d+)(?:,(\d+))?\)/);
                if (!m) return null;
                return { p: Number(m[1]), s: m[2] ? Number(m[2]) : 0 };
            };
            const ex = parseDec(normExisting);
            const tg = parseDec(normTarget);
            if (!ex || !tg) return false;
            const exIntDigits = ex.p - ex.s;
            const tgIntDigits = tg.p - tg.s;
            return tg.s >= ex.s && tgIntDigits >= exIntDigits && (tg.p > ex.p || tg.s > ex.s);
        }
        if (family === 'datetime') {
            const rank = (t: string): number => {
                const base = t.split('(')[0];
                if (base === 'smalldatetime') return 1;
                if (base === 'datetime' || base === 'timestamp' || base === 'timestampwithouttimezone') return 2;
                if (base === 'datetime2') return 3;
                if (base === 'datetimeoffset' || base === 'timestamptz' || base === 'timestampwithtimezone') return 4;
                return 0;
            };
            return rank(normTarget) > rank(normExisting);
        }
        return false;
    }

    private parseStringCapacity(normalizedType: string): number {
        if (normalizedType.includes('(max)') || normalizedType === 'text' || normalizedType === 'ntext') {
            return Number.POSITIVE_INFINITY;
        }
        const m = normalizedType.match(/\((\d+)\)/);
        return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
    }

    /**
     * Caps newly added non-PK, non-standard columns so ALTER TABLE evolution cannot push an existing
     * table past the dialect's in-row byte budget or column-count limit. Deferred fields remain synced
     * via `__mj_integration_CustomOverflow`.
     */
    private capAddedColumnsForRowSize(
        added: TargetColumnConfig[],
        existing: ExistingTableInfo,
        targetConfig: TargetTableConfig,
        platform: DatabasePlatform,
        warnings: string[]
    ): { kept: TargetColumnConfig[]; deferred: string[] } {
        if (added.length === 0) return { kept: added, deferred: [] };

        const dialect = GetDialect(platform);
        const maxRowBytes = dialect.MaxInRowSizeBytes;
        const maxCols = dialect.MaxColumnCount;
        if (maxRowBytes == null && maxCols == null) return { kept: added, deferred: [] };

        const pkSet = new Set((targetConfig.PrimaryKeyFields ?? []).map(p => p.toLowerCase()));
        const stdSet = new Set(Object.keys(STANDARD_COLUMN_DESCRIPTIONS).map(c => c.toLowerCase()));

        let usedBytes = existing.Columns.reduce(
            (sum, col) => sum + dialect.EstimateInRowBytes(col.SqlType),
            0
        );
        let colCount = existing.Columns.length;
        const byteBudget = maxRowBytes != null ? maxRowBytes - 60 : Number.POSITIVE_INFINITY;
        const colBudget = maxCols != null ? maxCols : Number.POSITIVE_INFINITY;

        const kept: TargetColumnConfig[] = [];
        const deferred: string[] = [];

        // Pass 1: always keep PK and standard integration columns
        for (const col of added) {
            const lower = col.TargetColumnName.toLowerCase();
            if (pkSet.has(lower) || stdSet.has(lower)) {
                kept.push(col);
                usedBytes += dialect.EstimateInRowBytes(col.TargetSqlType);
                colCount++;
            }
        }

        // Pass 2: add remaining columns while within row-size and column-count budgets
        for (const col of added) {
            const lower = col.TargetColumnName.toLowerCase();
            if (pkSet.has(lower) || stdSet.has(lower)) continue;
            const w = dialect.EstimateInRowBytes(col.TargetSqlType);
            if (usedBytes + w <= byteBudget && colCount + 1 <= colBudget) {
                kept.push(col);
                usedBytes += w;
                colCount++;
            } else {
                deferred.push(col.TargetColumnName);
            }
        }

        if (deferred.length > 0) {
            const sample = deferred.slice(0, 20).join(', ');
            const more = deferred.length > 20 ? `, … (+${deferred.length - 20} more)` : '';
            warnings.push(
                `Table ${targetConfig.SchemaName}.${targetConfig.TableName}: deferred ${deferred.length} added column(s) during evolution to stay within the ${maxRowBytes ?? maxCols} row/column budget; deferred values will be captured in __mj_integration_CustomOverflow. Deferred: ${sample}${more}.`
            );
        }

        return { kept, deferred };
    }

    /**
     * Classify a physical SQL type string into its broad type family so SchemaEvolution can
     * distinguish safe within-family adjustments (e.g. NVARCHAR(100) → NVARCHAR(255) or INT → BIGINT)
     * from cross-family conversions (e.g. NVARCHAR(255) → INT or DECIMAL) that can fail on stored
     * string values or silently round decimal places on existing tables.
     */
    private sqlTypeFamily(sqlType: string): string {
        const base = (sqlType ?? '')
            .toLowerCase()
            .split('(')[0]
            .trim()
            .split(/\s+/)
            .join(' ');
        if (base === 'nvarchar' || base === 'varchar' || base === 'nchar' || base === 'char' || base === 'ntext' || base === 'text' || base === 'string') {
            return 'string';
        }
        if (base === 'int' || base === 'integer' || base === 'bigint' || base === 'smallint' || base === 'tinyint') {
            return 'integer';
        }
        if (base === 'decimal' || base === 'numeric' || base === 'money' || base === 'smallmoney') {
            return 'decimal';
        }
        if (base === 'float' || base === 'real' || base === 'double precision' || base === 'double') {
            return 'float';
        }
        if (base === 'bit' || base === 'boolean' || base === 'bool') {
            return 'boolean';
        }
        if (base === 'datetimeoffset' || base === 'datetime2' || base === 'datetime' || base === 'smalldatetime' || base === 'timestamptz' || base === 'timestamp' || base === 'timestamp with time zone' || base === 'timestamp without time zone') {
            return 'datetime';
        }
        if (base === 'date') {
            return 'date';
        }
        if (base === 'time') {
            return 'time';
        }
        if (base === 'uniqueidentifier' || base === 'uuid') {
            return 'uuid';
        }
        return base;
    }
}
