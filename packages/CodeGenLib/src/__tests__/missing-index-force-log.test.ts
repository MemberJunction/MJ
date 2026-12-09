import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { SQLCodeGenBase, type GeneratedIndexSpec } from '../Database/sql_codegen';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { CodeGenConnection } from '../Database/codeGenDatabaseProvider';

class TestableSQLCodeGen extends SQLCodeGenBase {
    public async RunLoadExistingIndexes(pool: CodeGenConnection, entities: EntityInfo[]): Promise<void> {
        await this.loadExistingIndexes(pool, entities);
    }

    public CheckHasMissingGeneratedIndexes(entity: EntityInfo, generatedIndexSQL: string): boolean {
        return this.hasMissingGeneratedIndexes(entity, generatedIndexSQL);
    }

    public RunExtractGeneratedIndexNames(generatedIndexSQL: string): string[] {
        return this.extractGeneratedIndexNames(generatedIndexSQL);
    }

    public RunExtractGeneratedIndexSpecs(generatedIndexSQL: string): GeneratedIndexSpec[] {
        return this.extractGeneratedIndexSpecs(generatedIndexSQL);
    }

    public GetLoadedIndexes(): Set<string> | null {
        return this.existingIndexes;
    }

    public GetLoadedIndexKeyColumns(): Map<string, Array<Array<string | null>>> | null {
        return this.existingIndexKeyColumns;
    }
}

function makeFakeEntity(schemaName: string, baseTable: string): EntityInfo {
    return {
        Name: `MJ: ${baseTable}`,
        SchemaName: schemaName,
        BaseTable: baseTable,
    } as unknown as EntityInfo;
}

function makeMockPool(recordset: Record<string, unknown>[]): CodeGenConnection {
    return {
        query: vi.fn().mockResolvedValue({ recordset }),
    } as unknown as CodeGenConnection;
}

describe('Missing auto-generated index detection for single-pass CodeGen convergence', () => {
    describe('GetIndexNamesBySchemaSQL', () => {
        it('returns empty SQL for empty schema lists on both SQL Server and PostgreSQL', () => {
            expect(new SQLServerCodeGenProvider().GetIndexNamesBySchemaSQL([])).toBe('');
            expect(new PostgreSQLCodeGenProvider().GetIndexNamesBySchemaSQL([])).toBe('');
        });

        it('builds schema-filtered index catalog queries with key columns and filter/disabled metadata', () => {
            const sqlServerQuery = new SQLServerCodeGenProvider().GetIndexNamesBySchemaSQL(['__mj', "o'brien"]);
            expect(sqlServerQuery).toContain('sys.indexes');
            expect(sqlServerQuery).toContain('sys.index_columns');
            expect(sqlServerQuery).toContain('is_included_column = 0');
            expect(sqlServerQuery).toContain('has_filter');
            expect(sqlServerQuery).toContain('is_disabled');
            expect(sqlServerQuery).toContain('is_hypothetical');
            expect(sqlServerQuery).toContain('key_ordinal');
            expect(sqlServerQuery).toContain("'__mj'");
            expect(sqlServerQuery).toContain("'o''brien'");

            const pgQuery = new PostgreSQLCodeGenProvider().GetIndexNamesBySchemaSQL(['__mj', "o'brien"]);
            expect(pgQuery).toContain('pg_index');
            expect(pgQuery).toContain('indpred IS NOT NULL');
            expect(pgQuery).toContain('indnkeyatts');
            expect(pgQuery).toContain('key_ordinal');
            expect(pgQuery).toContain('column_name');
            expect(pgQuery).toContain("'__mj'");
            expect(pgQuery).toContain("'o''brien'");
        });
    });

    describe('SQLCodeGenBase.loadExistingIndexes & hasMissingGeneratedIndexes', () => {
        it('extracts SQL Server bracketed, PostgreSQL quoted, unquoted, and composite index specs', () => {
            const gen = new TestableSQLCodeGen();
            const sql = [
                'IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = \'IDX_AUTO_MJ_FKEY_GraphLink_RecordID\')',
                '    CREATE INDEX [IDX_AUTO_MJ_FKEY_GraphLink_RecordID] ON [__mj].[GraphLink] ([RecordID]);',
                'CREATE UNIQUE NONCLUSTERED INDEX [IDX_AUTO_MJ_SOFTPK_Sample] ON [__mj].[Sample] ([EntityID] ASC, [RecordID] DESC);',
                'CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graphlink_recordid"\n            ON __mj."GraphLink" ("RecordID");',
                'CREATE INDEX IDX_PLAIN_UNQUOTED ON __mj.Sample (Code);',
            ].join('\n');

            expect(gen.RunExtractGeneratedIndexNames(sql)).toEqual([
                'IDX_AUTO_MJ_FKEY_GraphLink_RecordID',
                'IDX_AUTO_MJ_SOFTPK_Sample',
                'idx_auto_mj_fkey_graphlink_recordid',
                'IDX_PLAIN_UNQUOTED',
            ]);

            expect(gen.RunExtractGeneratedIndexSpecs(sql)).toEqual([
                { Name: 'IDX_AUTO_MJ_FKEY_GraphLink_RecordID', KeyColumns: ['RecordID'] },
                { Name: 'IDX_AUTO_MJ_SOFTPK_Sample', KeyColumns: ['EntityID', 'RecordID'] },
                { Name: 'idx_auto_mj_fkey_graphlink_recordid', KeyColumns: ['RecordID'] },
                { Name: 'IDX_PLAIN_UNQUOTED', KeyColumns: ['Code'] },
            ]);
        });

        it('returns false when exact index name is present and true when absent with no covering prefix', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new SQLServerCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'GraphLink');
            const pool = makeMockPool([
                {
                    schema_name: '__mj',
                    table_name: 'GraphLink',
                    index_name: 'IDX_AUTO_MJ_FKEY_GraphLink_EntityID',
                    has_filter: false,
                    is_disabled: false,
                    is_hypothetical: false,
                    key_ordinal: 1,
                    column_name: 'EntityID',
                },
            ]);

            await gen.RunLoadExistingIndexes(pool, [entity]);
            expect(gen.GetLoadedIndexes()?.has('__mj.graphlink.idx_auto_mj_fkey_graphlink_entityid')).toBe(true);

            const existingOnlySQL = 'CREATE INDEX [IDX_AUTO_MJ_FKEY_GraphLink_EntityID] ON [__mj].[GraphLink] ([EntityID]);';
            expect(gen.CheckHasMissingGeneratedIndexes(entity, existingOnlySQL)).toBe(false);

            const withMissingPolymorphicIdxSQL = [
                existingOnlySQL,
                'CREATE INDEX [IDX_AUTO_MJ_FKEY_GraphLink_RecordID] ON [__mj].[GraphLink] ([RecordID]);',
            ].join('\n');
            expect(gen.CheckHasMissingGeneratedIndexes(entity, withMissingPolymorphicIdxSQL)).toBe(true);
        });

        it('returns false when a differently-named unfiltered index already leads with the required single column', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new SQLServerCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'AIAgentLearningCycleProposal');
            const pool = makeMockPool([
                {
                    schema_name: '__mj',
                    table_name: 'AIAgentLearningCycleProposal',
                    index_name: 'IX_AIAgentLearningCycleProposal_LearningCycle_TargetAgent',
                    has_filter: 0,
                    is_disabled: 0,
                    is_hypothetical: 0,
                    key_ordinal: 1,
                    column_name: 'LearningCycleID',
                },
                {
                    schema_name: '__mj',
                    table_name: 'AIAgentLearningCycleProposal',
                    index_name: 'IX_AIAgentLearningCycleProposal_LearningCycle_TargetAgent',
                    has_filter: 0,
                    is_disabled: 0,
                    is_hypothetical: 0,
                    key_ordinal: 2,
                    column_name: 'TargetAgentID',
                },
            ]);

            await gen.RunLoadExistingIndexes(pool, [entity]);

            const generatedSQL = [
                '-- Skipped when the index exists or another unfiltered index already leads with the column.',
                'IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = \'IDX_AUTO_MJ_FKEY_AIAgentLearningCycleProposal_LearningCycleID\')',
                'CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentLearningCycleProposal_LearningCycleID ON [__mj].[AIAgentLearningCycleProposal] ([LearningCycleID]);',
            ].join('\n');

            expect(gen.CheckHasMissingGeneratedIndexes(entity, generatedSQL)).toBe(false);
        });

        it('returns true when only a filtered, disabled, or hypothetical index leads with the column', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new SQLServerCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'AIAgentLearningCycleProposal');
            const pool = makeMockPool([
                {
                    schema_name: '__mj',
                    table_name: 'AIAgentLearningCycleProposal',
                    index_name: 'IX_Filtered',
                    has_filter: true,
                    is_disabled: false,
                    is_hypothetical: false,
                    key_ordinal: 1,
                    column_name: 'LearningCycleID',
                },
                {
                    schema_name: '__mj',
                    table_name: 'AIAgentLearningCycleProposal',
                    index_name: 'IX_Disabled',
                    has_filter: false,
                    is_disabled: true,
                    is_hypothetical: false,
                    key_ordinal: 1,
                    column_name: 'LearningCycleID',
                },
                {
                    schema_name: '__mj',
                    table_name: 'AIAgentLearningCycleProposal',
                    index_name: 'IX_Hypothetical',
                    has_filter: false,
                    is_disabled: false,
                    is_hypothetical: true,
                    key_ordinal: 1,
                    column_name: 'LearningCycleID',
                },
            ]);

            await gen.RunLoadExistingIndexes(pool, [entity]);
            expect(gen.GetLoadedIndexKeyColumns()?.get('__mj.aiagentlearningcycleproposal')).toBeUndefined();

            const generatedSQL = 'CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentLearningCycleProposal_LearningCycleID ON [__mj].[AIAgentLearningCycleProposal] ([LearningCycleID]);';
            expect(gen.CheckHasMissingGeneratedIndexes(entity, generatedSQL)).toBe(true);
        });

        it('checks full leading key prefix in order for multi-column generated indexes', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new SQLServerCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'PolymorphicLink');
            const multiColSQL = 'CREATE INDEX IDX_AUTO_MJ_SOFTPK_PolymorphicLink ON [__mj].[PolymorphicLink] ([EntityID], [RecordID]);';

            // Single-column index on (EntityID) alone does NOT cover (EntityID, RecordID)
            await gen.RunLoadExistingIndexes(
                makeMockPool([
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_EntityOnly',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 1,
                        column_name: 'EntityID',
                    },
                ]),
                [entity]
            );
            expect(gen.CheckHasMissingGeneratedIndexes(entity, multiColSQL)).toBe(true);

            // Reversed composite index (RecordID, EntityID) does NOT cover (EntityID, RecordID)
            await gen.RunLoadExistingIndexes(
                makeMockPool([
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_Reversed',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 1,
                        column_name: 'RecordID',
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_Reversed',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 2,
                        column_name: 'EntityID',
                    },
                ]),
                [entity]
            );
            expect(gen.CheckHasMissingGeneratedIndexes(entity, multiColSQL)).toBe(true);

            // Unfiltered composite index leading with (EntityID, RecordID, CreatedAt) DOES cover (EntityID, RecordID)
            await gen.RunLoadExistingIndexes(
                makeMockPool([
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_CompositeCovering',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 1,
                        column_name: 'EntityID',
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_CompositeCovering',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 2,
                        column_name: 'RecordID',
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'PolymorphicLink',
                        index_name: 'IX_CompositeCovering',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 3,
                        column_name: 'CreatedAt',
                    },
                ]),
                [entity]
            );
            expect(gen.CheckHasMissingGeneratedIndexes(entity, multiColSQL)).toBe(false);
        });

        it('returns true when the required column is non-leading or follows an expression slot', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new PostgreSQLCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'AIAgentLearningCycleProposal');
            await gen.RunLoadExistingIndexes(
                makeMockPool([
                    {
                        schema_name: '__mj',
                        table_name: 'AIAgentLearningCycleProposal',
                        index_name: 'ix_other_then_learning_cycle',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 1,
                        column_name: 'OtherCol',
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'AIAgentLearningCycleProposal',
                        index_name: 'ix_other_then_learning_cycle',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 2,
                        column_name: 'LearningCycleID',
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'AIAgentLearningCycleProposal',
                        index_name: 'ix_expr_then_learning_cycle',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 1,
                        column_name: null,
                    },
                    {
                        schema_name: '__mj',
                        table_name: 'AIAgentLearningCycleProposal',
                        index_name: 'ix_expr_then_learning_cycle',
                        has_filter: false,
                        is_disabled: false,
                        is_hypothetical: false,
                        key_ordinal: 2,
                        column_name: 'LearningCycleID',
                    },
                ]),
                [entity]
            );

            const pgGeneratedSQL = [
                'DO $$',
                'BEGIN',
                '    IF NOT EXISTS (SELECT 1 FROM pg_index) THEN',
                '        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_aiagentlearningcycleproposal_learningcycleid"',
                '            ON __mj."AIAgentLearningCycleProposal" ("LearningCycleID");',
                '    END IF;',
                'END',
                '$$;',
            ].join('\n');

            expect(gen.CheckHasMissingGeneratedIndexes(entity, pgGeneratedSQL)).toBe(true);
        });

        it('returns false when existingIndexes could not be loaded or generated SQL is empty', () => {
            const gen = new TestableSQLCodeGen();
            const entity = makeFakeEntity('__mj', 'GraphLink');
            expect(
                gen.CheckHasMissingGeneratedIndexes(
                    entity,
                    'CREATE INDEX [IDX_AUTO_MJ_FKEY_GraphLink_RecordID] ON [__mj].[GraphLink] ([RecordID]);'
                )
            ).toBe(false);
        });
    });
});
