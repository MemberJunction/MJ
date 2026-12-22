/**
 * SchemaBuilder — orchestrates the full schema generation pipeline for integrations.
 * Thin wrapper around @memberjunction/schema-engine: converts integration-specific
 * types (TargetTableConfig) to generic TableDefinition, delegates DDL generation
 * to SchemaEngine, then adds integration-specific artifacts (soft FKs, metadata).
 */
import type {
    DatabasePlatform,
    EmittedFile,
    ExistingTableInfo,
    SchemaBuilderInput,
    SchemaBuilderOutput,
    SoftFKEntry,
    TargetTableConfig,
    TargetColumnConfig,
} from './interfaces.js';
import {
    SchemaEngine,
    DDLGenerator as GenericDDLGenerator,
    MigrationFileWriter as GenericMigrationWriter,
    RuntimeSchemaManager,
    type TableDefinition,
    type ColumnDefinition,
    type SchemaFieldType,
    type RSUPipelineInput,
    type RSUPipelineResult,
} from '@memberjunction/schema-engine';
import { SoftFKConfigEmitter } from './SoftFKConfigEmitter.js';
import { MetadataEmitter } from './MetadataEmitter.js';
import { existsSync, readFileSync } from 'node:fs';
import { SchemaEvolution } from './SchemaEvolution.js';
import {
    OrderSoftPrimaryKeyIndexColumns,
    STANDARD_COLUMN_DESCRIPTIONS,
    ValidateIdentifier,
    type StandardIntegrationColumnName,
} from './DDLGenerator.js';
import { IsIntegrationWriteAllowed } from './AccessControl.js';
import { GetDialect } from '@memberjunction/sql-dialect';

/**
 * Main entry point for the Integration Schema Builder.
 * Delegates DDL generation to @memberjunction/schema-engine and adds
 * integration-specific artifacts (sync columns, soft FKs, metadata files).
 */
export class SchemaBuilder {
    private readonly engine = new SchemaEngine();
    private readonly softFKEmitter = new SoftFKConfigEmitter();
    private readonly metaEmitter = new MetadataEmitter();
    private readonly evolution = new SchemaEvolution();

    /**
     * Build all artifacts for a set of integration target tables.
     */
    BuildSchema(input: SchemaBuilderInput): SchemaBuilderOutput {
        const output: SchemaBuilderOutput = {
            MigrationFiles: [],
            AdditionalSchemaInfoUpdate: null,
            MetadataFiles: [],
            Warnings: [],
            Errors: [],
        };

        // Step 1: Validate access control
        const accessErrors = this.validateAccessControl(input);
        if (accessErrors.length > 0) {
            output.Errors.push(...accessErrors);
            return output;
        }

        // Step 2: Pre-flight collision checks
        const collisionWarnings = this.checkCollisions(input);
        output.Warnings.push(...collisionWarnings);

        // Step 3: Separate new tables vs evolution
        const { newConfigs, evolutionConfigs } = this.classifyConfigs(input);

        // Step 4: Generate DDL using SchemaEngine
        const ddlParts: string[] = [];

        // Schema creation statements (deduplicate by schema name)
        const schemasToCreate = this.getUniqueSchemas(newConfigs);
        for (const schemaName of schemasToCreate) {
            ddlParts.push(this.engine.GenerateCreateSchema(schemaName, input.Platform));
            const prefix = this.resolveSchemaInfoPrefix(input.SchemaInfoPrefixes, schemaName);
            if (prefix) {
                ddlParts.push(this.generateSchemaInfoPrefixSQL(schemaName, prefix, input.Platform));
            }
            ddlParts.push(''); // blank line separator
        }

        // Convert new tables → TableDefinition and generate CREATE TABLE via SchemaEngine DDLGenerator
        // Note: we use DDLGenerator directly (not SchemaEngine.GenerateMigration) because
        // integrations may target __mj schema with proper access control, and SchemaValidator
        // blocks __mj by default. Integration access control is handled in Step 1 above.
        const ddlGen = new GenericDDLGenerator();
        for (const config of newConfigs) {
            // Dialect-aware row-size guard: a dialect with a hard in-row size limit (SQL Server's
            // ~8060 bytes) makes very wide tables (600+ columns) impossible to INSERT into — cap to a
            // fitting core subset + warn, rather than emit a doomed table. No-op on dialects with no
            // in-row limit (PostgreSQL/TOAST). Mutates config.Columns.
            output.Warnings.push(...this.capColumnsForRowSize(config, input.Platform));
        }

        // Resolve Soft FKs and Organic Keys onto all TargetTableConfigs BEFORE DDL generation so
        // both new tables (CreateTable) and evolved tables (AlterTable) emit non-unique indexes
        // on Soft PK, Soft FK, and Organic Key columns.
        this.populateSoftFKsAndOrganicKeys(input);

        for (const config of newConfigs) {
            const tableDef = this.convertToTableDefinition(config, input.Platform);
            // IfNotExists: integration Create-Tables must be idempotent — a physical table
            // may already exist with no MJ entity yet (e.g. a prior run created the table but
            // CodeGen hadn't created the entity), and re-running must not collide.
            ddlParts.push(ddlGen.GenerateCreateTable(tableDef, input.Platform, { IfNotExists: true }));
            const grantSQL = this.generateIntegrationTableGrantSQL(config.SchemaName, config.TableName, input.Platform);
            if (grantSQL) {
                ddlParts.push(grantSQL);
            }
            ddlParts.push(''); // blank line separator
        }

        // Evolution statements (ALTER TABLE) — uses integration-specific SchemaEvolution
        for (const { config, existing } of evolutionConfigs) {
            const sourceObj = input.SourceSchema.Objects.find(o => o.ExternalName === config.SourceObjectName);
            if (!sourceObj) continue;

            const diff = this.evolution.DiffSchema(sourceObj, config, existing, input.Platform);
            if (diff.Warnings.length > 0) {
                output.Warnings.push(...diff.Warnings);
            }
            const hasDroppedIndexes = (diff.DroppedIndexes?.length ?? 0) > 0;
            const hasIndexWork = hasDroppedIndexes || ((diff.AddedIndexes?.length ?? 0) > 0 && (
                existing.Indexes !== undefined ||
                diff.AddedColumns.length > 0 ||
                diff.ModifiedColumns.length > 0
            ));
            if (diff.AddedColumns.length === 0 && diff.ModifiedColumns.length === 0 && diff.RemovedColumns.length === 0 && !hasIndexWork) {
                continue; // No changes
            }

            ddlParts.push(this.evolution.GenerateEvolutionMigration(diff, config.SchemaName, config.TableName, input.Platform));
            const grantSQL = this.generateIntegrationTableGrantSQL(config.SchemaName, config.TableName, input.Platform);
            if (grantSQL) {
                ddlParts.push(grantSQL);
            }
            ddlParts.push(''); // blank line separator
        }

        // Emit a single migration file if there's any DDL
        if (ddlParts.some(p => p.trim().length > 0)) {
            const tableNames = [
                ...newConfigs.map(c => c.TableName),
                ...evolutionConfigs.map(({ config }) => config.TableName),
            ];
            const action = newConfigs.length > 0 ? 'CreateTables' : 'AlterTables';
            const migrationWriter = new GenericMigrationWriter();
            const now = new Date();
            const timestamps = migrationWriter.GenerateTimestampSequence(1, now);
            const filePath = migrationWriter.GenerateMigrationFileName(
                input.SourceType, action, input.MJVersion, input.MigrationsDir, timestamps[0], 'Integration'
            );
            output.MigrationFiles = [migrationWriter.WrapInMigrationFile(ddlParts.join('\n'), {
                SourceType: input.SourceType,
                ObjectName: tableNames.join(', '),
                Action: action,
                GeneratedBy: 'MJ Integration Schema Builder (via SchemaEngine)',
                Timestamp: new Date().toISOString(),
            }, filePath)];
        }

        // Step 5: Generate soft PK and FK config
        const allConfigs = [...newConfigs, ...evolutionConfigs.map(ec => ec.config)];
        const allSoftFKs = this.collectSoftFKs(input, evolutionConfigs);
        // Always emit additionalSchemaInfo — every integration table needs a soft PK
        if (allConfigs.length > 0) {
            const existingContent = this.readFileIfExists(input.AdditionalSchemaInfoPath);
            const existingConfig = this.softFKEmitter.ParseExistingConfig(existingContent);
            const withPKs = this.softFKEmitter.MergeSoftPKs(existingConfig, allConfigs);
            // This run's PK/FK resolution REPLACES the prior run's entries for the
            // tables it covers (adds new, removes gone) — clear their FKs before the rebuild so
            // a stale FK never outlives the resolution that once declared it. Clearing happens
            // even when allSoftFKs is empty (a table that lost every FK ends clear).
            const cleared = this.softFKEmitter.ClearForeignKeysForTables(withPKs, allConfigs);
            const merged = allSoftFKs.length > 0
                ? this.softFKEmitter.MergeSchemaConfig(cleared, allSoftFKs)
                : cleared;
            output.AdditionalSchemaInfoUpdate = this.softFKEmitter.EmitConfigFile(
                input.AdditionalSchemaInfoPath, merged
            );
        }

        // Step 6: Generate metadata files for __mj entity targets
        const mjTargets = input.TargetConfigs.filter(c => c.SchemaName === '__mj');
        if (mjTargets.length > 0) {
            const entityNames = mjTargets.map(c => c.EntityName);
            output.MetadataFiles.push(
                this.metaEmitter.EmitEntitySettingsFile(entityNames, input.MetadataDir)
            );
            output.MetadataFiles.push(
                this.metaEmitter.EmitMjSyncConfig(input.MetadataDir)
            );
        }

        return output;
    }

    // ─── RSU Pipeline Integration ──────────────────────────────────────

    /**
     * Build schema artifacts AND execute the full Runtime Schema Update pipeline.
     *
     * This is the end-to-end integration flow:
     *   1. Call BuildSchema() to generate migration SQL, soft FK config, and metadata
     *   2. Feed the output into RuntimeSchemaManager.RunPipeline()
     *   3. Pipeline executes: migration → CodeGen → compile → restart MJAPI → git commit/PR
     *
     * Returns both the SchemaBuilderOutput and the RSU pipeline result.
     *
     * @param input — Standard SchemaBuilderInput
     * @param rsuOptions — Optional overrides for the RSU pipeline (e.g., SkipGitCommit, SkipRestart)
     */
    async RunSchemaPipeline(
        input: SchemaBuilderInput,
        rsuOptions?: { SkipGitCommit?: boolean; SkipRestart?: boolean }
    ): Promise<{ SchemaOutput: SchemaBuilderOutput; PipelineResult: RSUPipelineResult }> {
        // Step 1: Generate all schema artifacts
        const schemaOutput = this.BuildSchema(input);

        // If BuildSchema produced errors, return immediately without running pipeline
        if (schemaOutput.Errors.length > 0) {
            return {
                SchemaOutput: schemaOutput,
                PipelineResult: {
                    Success: false,
                    APIRestarted: false,
                    GitCommitSuccess: false,
                    Steps: [],
                    ErrorMessage: `Schema generation failed: ${schemaOutput.Errors.join('; ')}`,
                    ErrorStep: 'BuildSchema',
                },
            };
        }

        // If no migration files were produced, nothing to execute
        if (schemaOutput.MigrationFiles.length === 0) {
            return {
                SchemaOutput: schemaOutput,
                PipelineResult: {
                    Success: true,
                    APIRestarted: false,
                    GitCommitSuccess: false,
                    Steps: [{ Name: 'BuildSchema', Status: 'skipped', DurationMs: 0, Message: 'No migration SQL produced — no schema changes needed' }],
                },
            };
        }

        // Step 2: Build RSU pipeline input from SchemaBuilder output
        const rsuInput = this.BuildRSUInput(schemaOutput, input, rsuOptions);

        // Step 3: Execute the RSU pipeline.
        //
        // Retrying wrapper, not the bare RunPipeline: this is the path every `ApplyAll` /
        // `ApplyAllBatch` install runs through, and its expensive middle steps
        // (ExecuteMigration, RunCodeGen, CompileTypeScript, RestartMJAPI) fail transiently —
        // a dropped connection during the migration, an EBUSY during compile, an MJAPI that
        // isn't back up yet. `RunPipelineWithRetry` already whitelists exactly those four
        // steps and refuses to retry validation or git; the callers simply never used it, so
        // an install died on a hiccup that a 5s backoff would have absorbed.
        const rsm = RuntimeSchemaManager.Instance;
        const pipelineResult = await rsm.RunPipelineWithRetry(rsuInput);

        return { SchemaOutput: schemaOutput, PipelineResult: pipelineResult };
    }

    /**
     * Convert SchemaBuilderOutput into an RSUPipelineInput suitable for
     * RuntimeSchemaManager.RunPipeline().
     */
    public BuildRSUInput(
        schemaOutput: SchemaBuilderOutput,
        input: SchemaBuilderInput,
        rsuOptions?: { SkipGitCommit?: boolean; SkipRestart?: boolean; AdditionalSchemaInfoAuthoritative?: boolean }
    ): RSUPipelineInput {
        // Combine all migration file contents into a single SQL block
        const migrationSQL = schemaOutput.MigrationFiles
            .map(f => f.Content)
            .join('\n\n');

        // Collect affected table names from the target configs
        const affectedTables = input.TargetConfigs.map(
            c => `${c.SchemaName}.${c.TableName}`
        );

        // Build metadata files array for the pipeline
        const metadataFiles: Array<{ Path: string; Content: string }> = [];
        for (const mf of schemaOutput.MetadataFiles) {
            metadataFiles.push({ Path: mf.FilePath, Content: mf.Content });
        }

        return {
            MigrationSQL: migrationSQL,
            Description: `Integration: ${input.SourceType} — ${affectedTables.join(', ')}`,
            AffectedTables: affectedTables,
            AdditionalSchemaInfo: schemaOutput.AdditionalSchemaInfoUpdate?.Content,
            AdditionalSchemaInfoAuthoritative: rsuOptions?.AdditionalSchemaInfoAuthoritative,
            MetadataFiles: metadataFiles.length > 0 ? metadataFiles : undefined,
            SkipGitCommit: rsuOptions?.SkipGitCommit,
            SkipRestart: rsuOptions?.SkipRestart,
        };
    }

    // ─── Conversion: Integration types → SchemaEngine types ─────────────

    /**
     * Convert an integration TargetTableConfig to a generic TableDefinition.
     * Adds integration-specific sync columns via AdditionalColumns.
     */
    private convertToTableDefinition(config: TargetTableConfig, platform: DatabasePlatform): TableDefinition {
        const softPKIndexCols = OrderSoftPrimaryKeyIndexColumns(config.PrimaryKeyFields);
        return {
            SchemaName: config.SchemaName,
            TableName: config.TableName,
            EntityName: config.EntityName,
            Description: config.Description,
            Columns: config.Columns.map(c => this.convertColumn(c)),
            SoftPrimaryKeys: config.PrimaryKeyFields,
            SoftPrimaryKeyIndexColumns: softPKIndexCols,
            ForeignKeys: (config.SoftForeignKeys ?? []).map(fk => ({
                ColumnName: fk.FieldName,
                ReferencedSchema: fk.TargetSchemaName,
                ReferencedTable: fk.TargetTableName,
                ReferencedColumn: fk.TargetFieldName,
                IsSoft: true,
            })),
            OrganicKeys: config.OrganicKeyFields,
            AdditionalColumns: this.integrationSyncColumns(platform),
        };
    }

    private resolveSchemaInfoPrefix(
        prefixes: Record<string, string> | undefined,
        schemaName: string
    ): string | null {
        if (!prefixes) return null;
        if (prefixes[schemaName]) return prefixes[schemaName];
        const lower = schemaName.toLowerCase();
        for (const [k, v] of Object.entries(prefixes)) {
            if (k.toLowerCase() === lower && v) {
                return v;
            }
        }
        return null;
    }

    /**
     * Generates an idempotent `__mj.SchemaInfo` insert so CodeGen applies the prefix
     * when generating entities for a dedicated 'Per Instance' schema.
     */
    private generateSchemaInfoPrefixSQL(
        schemaName: string,
        rawPrefix: string,
        platform: DatabasePlatform
    ): string {
        const cappedPrefix = rawPrefix.trimStart().slice(0, 25);
        const escapedSchema = schemaName.replace(/'/g, "''");
        const escapedPrefix = cappedPrefix.replace(/'/g, "''");
        if (platform === 'sqlserver') {
            return (
                `IF NOT EXISTS (SELECT 1 FROM [__mj].[SchemaInfo] WHERE [SchemaName] = N'${escapedSchema}')\n` +
                `    INSERT INTO [__mj].[SchemaInfo] ([ID], [SchemaName], [EntityIDMin], [EntityIDMax], [EntityNamePrefix])\n` +
                `    VALUES (NEWID(), N'${escapedSchema}', 1, 999999, N'${escapedPrefix}');`
            );
        }
        return (
            `INSERT INTO __mj."SchemaInfo" ("ID", "SchemaName", "EntityIDMin", "EntityIDMax", "EntityNamePrefix")\n` +
            `VALUES (gen_random_uuid(), '${escapedSchema}', 1, 999999, '${escapedPrefix}')\n` +
            `ON CONFLICT ("SchemaName") DO NOTHING;`
        );
    }

    /**
     * Populate each TargetTableConfig's SoftForeignKeys (from SourceSchema relationships/FK fields)
     * and OrganicKeyFields (from SourceObjectInfo fields marked IsUniqueKey && !IsPrimaryKey) prior
     * to DDL generation so both CREATE TABLE and ALTER TABLE emit non-unique indexes for them.
     */
    private populateSoftFKsAndOrganicKeys(input: SchemaBuilderInput): void {
        const resolvedFKs = this.softFKEmitter.GenerateConfigEntries(input.SourceSchema, input.TargetConfigs);
        for (const config of input.TargetConfigs) {
            const existingFKs = config.SoftForeignKeys ?? [];
            const seenFields = new Set(existingFKs.map(fk => fk.FieldName.toLowerCase()));
            const mergedFKs = [...existingFKs];
            for (const fk of resolvedFKs) {
                if (
                    fk.SchemaName.toLowerCase() === config.SchemaName.toLowerCase() &&
                    fk.TableName.toLowerCase() === config.TableName.toLowerCase() &&
                    !seenFields.has(fk.FieldName.toLowerCase())
                ) {
                    seenFields.add(fk.FieldName.toLowerCase());
                    mergedFKs.push(fk);
                }
            }
            config.SoftForeignKeys = mergedFKs;

            const sourceObj = input.SourceSchema.Objects.find(o => o.ExternalName === config.SourceObjectName);
            if (sourceObj) {
                const existingOKs = config.OrganicKeyFields ?? [];
                const seenTuples = new Set(existingOKs.map(t => t.map(c => c.toLowerCase()).join(',')));
                const mergedOKs = [...existingOKs];
                for (const field of sourceObj.Fields) {
                    if (field.IsUniqueKey && !field.IsPrimaryKey) {
                        const targetCol = config.Columns.find(c => c.SourceFieldName === field.Name);
                        if (targetCol) {
                            const key = targetCol.TargetColumnName.toLowerCase();
                            if (!seenTuples.has(key)) {
                                seenTuples.add(key);
                                mergedOKs.push([targetCol.TargetColumnName]);
                            }
                        }
                    }
                }
                if (mergedOKs.length > 0) {
                    config.OrganicKeyFields = mergedOKs;
                }
            }
        }
    }

    /** Convert a TargetColumnConfig to a generic ColumnDefinition. */
    private convertColumn(col: TargetColumnConfig): ColumnDefinition {
        return {
            Name: col.TargetColumnName,
            Type: 'string' as SchemaFieldType, // Overridden by RawSqlType
            RawSqlType: col.TargetSqlType,
            IsNullable: col.IsNullable,
            MaxLength: col.MaxLength ?? undefined,
            Precision: col.Precision ?? undefined,
            Scale: col.Scale ?? undefined,
            DefaultValue: col.DefaultValue ?? undefined,
            Description: col.Description,
        };
    }

    /**
     * Dialect-aware row-size guard. A dialect that reports a hard in-row size limit
     * ({@link SQLDialect.MaxInRowSizeBytes} — e.g. SQL Server's ~8060 bytes) pushes only
     * variable-length values off-row, leaving a small in-row pointer. A very wide table (hundreds of
     * columns — e.g. a 600+ field CRM object) can exceed that limit with the pointers alone, so NO row
     * can ever be inserted: every INSERT fails with a cryptic "Cannot create a row of size N ..." error
     * and the table is dead on arrival. Rather than emit such a doomed table, we cap the materialized
     * columns to a declared-priority CORE SUBSET that fits — always keeping the primary-key columns —
     * and return a structured warning naming the deferred fields. The deferred fields still sync to the
     * source and land in __mj_integration_CustomOverflow (not lost); they are simply not persisted as
     * typed columns. Dialects with no in-row limit (PostgreSQL/TOAST) only get a soft advisory as the
     * hard column-count cap nears. The per-type in-row footprint and both limits come from the dialect,
     * so there is no platform branching here. Mutates config.Columns in place to the kept subset so all
     * downstream steps (DDL, soft FK, metadata) operate on the columns that actually exist.
     */
    private capColumnsForRowSize(config: TargetTableConfig, platform: DatabasePlatform): string[] {
        const dialect = GetDialect(platform);
        const maxRowBytes = dialect.MaxInRowSizeBytes;
        const maxCols = dialect.MaxColumnCount;

        // Dialects with no in-row size limit (e.g. PostgreSQL/TOAST) can never have a doomed-row table;
        // only advise as the hard column-count cap nears (no graceful subset needed — rare).
        if (maxRowBytes == null) {
            if (maxCols != null && config.Columns.length > maxCols - 100) {
                return [`Table ${config.SchemaName}.${config.TableName} has ${config.Columns.length} columns, approaching the ${maxCols}-column hard limit. Consider splitting the object.`];
            }
            return [];
        }

        const BUDGET = maxRowBytes - 60; // safety margin under the dialect's hard in-row limit
        const SYNC_RESERVE = 400; // generous in-row floor for ID + __mj timestamps + the __mj_integration_* sync columns
        const totalCols = config.Columns.length;
        const pkSet = new Set((config.PrimaryKeyFields ?? []).map(p => p.toLowerCase()));

        let used = SYNC_RESERVE;
        const keptNames = new Set<string>();
        const deferred: string[] = [];

        // Pass 1 — primary-key columns are identity; always kept, counted first.
        for (const col of config.Columns) {
            if (pkSet.has(col.TargetColumnName.toLowerCase())) {
                keptNames.add(col.TargetColumnName);
                used += dialect.EstimateInRowBytes(col.TargetSqlType);
            }
        }
        // Pass 2 — remaining columns in declared order until the budget is exhausted.
        for (const col of config.Columns) {
            if (pkSet.has(col.TargetColumnName.toLowerCase())) continue;
            const w = dialect.EstimateInRowBytes(col.TargetSqlType);
            if (used + w <= BUDGET) {
                keptNames.add(col.TargetColumnName);
                used += w;
            } else {
                deferred.push(col.TargetColumnName);
            }
        }

        if (deferred.length === 0) return [];

        // Keep declared order for stable, reviewable DDL.
        config.Columns = config.Columns.filter(c => keptNames.has(c.TargetColumnName));
        const sample = deferred.slice(0, 20).join(', ');
        const more = deferred.length > 20 ? `, … (+${deferred.length - 20} more)` : '';
        return [
            `Table ${config.SchemaName}.${config.TableName}: deferred ${deferred.length} of ${totalCols} columns to stay within the ${maxRowBytes}-byte in-row row-size limit ` +
            `(in-row row-overflow pointers alone would exceed it). Materialized a ${config.Columns.length}-column core subset; all primary-key columns retained. ` +
            `Deferred fields still sync and are captured in __mj_integration_CustomOverflow, but are not persisted as typed columns. ` +
            `Deferred: ${sample}${more}.`,
        ];
    }

    /** Integration-specific sync columns added to every integration table. */
    private integrationSyncColumns(platform: DatabasePlatform): ColumnDefinition[] {
        const columns: Array<ColumnDefinition & { Name: StandardIntegrationColumnName }> = [
            {
                Name: '__mj_integration_InstanceCode',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(50)' : 'VARCHAR(50)',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_SyncStatus',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(50)' : 'VARCHAR(50)',
                IsNullable: false,
                DefaultValue: "'Active'",
            },
            {
                Name: '__mj_integration_LastSyncedAt',
                Type: 'datetime' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_LastSyncedSnapshot',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(MAX)' : 'TEXT',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_SyncMessage',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(MAX)' : 'TEXT',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_ContentHash',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(64)' : 'VARCHAR(64)',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_CustomOverflow',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(MAX)' : 'TEXT',
                IsNullable: true,
            },
            // ── Per-record sync ledger (plan §2.5) ──────────────────────────────────────
            {
                Name: '__mj_integration_ExternalVersion',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(255)' : 'VARCHAR(255)',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_LastSeenModifiedValue',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(255)' : 'VARCHAR(255)',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_LastReconciledAt',
                Type: 'datetime' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_LastWriterDirection',
                Type: 'string' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'NVARCHAR(10)' : 'VARCHAR(10)',
                IsNullable: true,
            },
            {
                Name: '__mj_integration_IsTombstoned',
                Type: 'boolean' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'BIT' : 'BOOLEAN',
                IsNullable: false,
                DefaultValue: platform === 'sqlserver' ? '0' : 'FALSE',
            },
            {
                Name: '__mj_integration_DeletedDetectedAt',
                Type: 'datetime' as SchemaFieldType,
                RawSqlType: platform === 'sqlserver' ? 'DATETIMEOFFSET' : 'TIMESTAMPTZ',
                IsNullable: true,
            },
        ];
        return columns.map(c => ({ ...c, Description: STANDARD_COLUMN_DESCRIPTIONS[c.Name] }));
    }

    /**
     * Extract DDL body from a wrapped migration file (strips the header comments).
     * SchemaEngine wraps DDL in a migration header — we need just the DDL
     * since we produce our own single consolidated migration file.
     */
    private readFileIfExists(filePath: string): string | null {
        try {
            if (existsSync(filePath)) {
                return readFileSync(filePath, 'utf-8');
            }
        } catch { /* file doesn't exist yet */ }
        return null;
    }

    // ─── Validation & Classification ────────────────────────────────────

    private validateAccessControl(input: SchemaBuilderInput): string[] {
        const errors: string[] = [];
        for (const config of input.TargetConfigs) {
            if (config.SchemaName === '__mj') {
                const settings = input.EntitySettingsForTargets[config.EntityName] ?? [];
                const result = IsIntegrationWriteAllowed(config.EntityName, config.SchemaName, settings);
                if (!result.Allowed) {
                    errors.push(result.Reason);
                }
            }
        }
        return errors;
    }

    private checkCollisions(input: SchemaBuilderInput): string[] {
        const warnings: string[] = [];
        const existingNames = new Set(input.ExistingTables.map(t => `${t.SchemaName}.${t.TableName}`.toLowerCase()));

        for (const config of input.TargetConfigs) {
            const key = `${config.SchemaName}.${config.TableName}`.toLowerCase();
            if (existingNames.has(key)) {
                warnings.push(`Table ${config.SchemaName}.${config.TableName} already exists — will generate ALTER TABLE if fields differ.`);
            }
        }

        return warnings;
    }

    private classifyConfigs(input: SchemaBuilderInput): {
        newConfigs: TargetTableConfig[];
        evolutionConfigs: Array<{ config: TargetTableConfig; existing: ExistingTableInfo }>;
    } {
        const existingMap = new Map<string, ExistingTableInfo>();
        for (const t of input.ExistingTables) {
            existingMap.set(`${t.SchemaName}.${t.TableName}`.toLowerCase(), t);
        }

        const newConfigs: TargetTableConfig[] = [];
        const evolutionConfigs: Array<{ config: TargetTableConfig; existing: ExistingTableInfo }> = [];

        for (const config of input.TargetConfigs) {
            const key = `${config.SchemaName}.${config.TableName}`.toLowerCase();
            const existing = existingMap.get(key);
            if (existing) {
                evolutionConfigs.push({ config, existing });
            } else {
                newConfigs.push(config);
            }
        }

        return { newConfigs, evolutionConfigs };
    }

    private getUniqueSchemas(configs: TargetTableConfig[]): string[] {
        const schemas = new Set<string>();
        for (const config of configs) {
            schemas.add(config.SchemaName);
        }
        return Array.from(schemas);
    }

    private collectSoftFKs(
        input: SchemaBuilderInput,
        evolutionConfigs: Array<{ config: TargetTableConfig; existing: ExistingTableInfo }>
    ): SoftFKEntry[] {
        // From source relationships
        const fromSource = this.softFKEmitter.GenerateConfigEntries(input.SourceSchema, input.TargetConfigs);
        const seen = new Set(
            fromSource.map(fk => `${fk.SchemaName}.${fk.TableName}.${fk.FieldName}`.toLowerCase())
        );

        // From evolution (new FK columns)
        for (const { config, existing } of evolutionConfigs) {
            const sourceObj = input.SourceSchema.Objects.find(o => o.ExternalName === config.SourceObjectName);
            if (!sourceObj) continue;
            const diff = this.evolution.DiffSchema(sourceObj, config, existing, input.Platform);
            const newFKs = this.evolution.GenerateEvolutionSoftFKUpdates(diff, config);
            for (const fk of newFKs) {
                const key = `${fk.SchemaName}.${fk.TableName}.${fk.FieldName}`.toLowerCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    fromSource.push(fk);
                }
            }
        }

        return fromSource;
    }

    /**
     * Emit an idempotent single-statement SQL Server grant giving `[cdp_Integration]`
     * minimal table-level DML (`SELECT, UPDATE, DELETE`) on an integration-owned target
     * table. Required so a `cdp_*`-only API login (without `db_datawriter`) can run
     * set-based `IntegrationEngine.touchLastReconciledAt` (`UPDATE`) and
     * `ClearRekeyedObjectData` (`DELETE`). Returns `null` on PostgreSQL.
     */
    private generateIntegrationTableGrantSQL(
        schemaName: string,
        tableName: string,
        platform: DatabasePlatform
    ): string | null {
        if (platform !== 'sqlserver') return null;
        ValidateIdentifier(schemaName, 'schema');
        ValidateIdentifier(tableName, 'table');
        const d = GetDialect(platform);
        const fullTable = `${d.QuoteIdentifier(schemaName)}.${d.QuoteIdentifier(tableName)}`;
        return (
            `IF OBJECT_ID(N'${fullTable}', N'U') IS NOT NULL ` +
            `AND DATABASE_PRINCIPAL_ID(N'cdp_Integration') IS NOT NULL ` +
            `GRANT SELECT, UPDATE, DELETE ON ${fullTable} TO [cdp_Integration];`
        );
    }

}
