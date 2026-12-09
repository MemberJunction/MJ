import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { SQLCodeGenBase } from '../Database/sql_codegen';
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

    public GetLoadedIndexes(): Set<string> | null {
        return this.existingIndexes;
    }
}

function makeFakeEntity(schemaName: string, baseTable: string): EntityInfo {
    return {
        Name: `MJ: ${baseTable}`,
        SchemaName: schemaName,
        BaseTable: baseTable,
    } as unknown as EntityInfo;
}

describe('Missing auto-generated index detection for single-pass CodeGen convergence', () => {
    describe('GetIndexNamesBySchemaSQL', () => {
        it('returns empty SQL for empty schema lists on both SQL Server and PostgreSQL', () => {
            expect(new SQLServerCodeGenProvider().GetIndexNamesBySchemaSQL([])).toBe('');
            expect(new PostgreSQLCodeGenProvider().GetIndexNamesBySchemaSQL([])).toBe('');
        });

        it('builds schema-filtered index catalog queries with single-quote escaping', () => {
            const sqlServerQuery = new SQLServerCodeGenProvider().GetIndexNamesBySchemaSQL(['__mj', "o'brien"]);
            expect(sqlServerQuery).toContain('sys.indexes');
            expect(sqlServerQuery).toContain("'__mj'");
            expect(sqlServerQuery).toContain("'o''brien'");

            const pgQuery = new PostgreSQLCodeGenProvider().GetIndexNamesBySchemaSQL(['__mj', "o'brien"]);
            expect(pgQuery).toContain('pg_index');
            expect(pgQuery).toContain("'__mj'");
            expect(pgQuery).toContain("'o''brien'");
        });
    });

    describe('SQLCodeGenBase.loadExistingIndexes & hasMissingGeneratedIndexes', () => {
        it('extracts SQL Server bracketed, PostgreSQL quoted, and unquoted index names', () => {
            const gen = new TestableSQLCodeGen();
            const sql = [
                'IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = \'IDX_AUTO_MJ_FKEY_GraphLink_RecordID\')',
                '    CREATE INDEX [IDX_AUTO_MJ_FKEY_GraphLink_RecordID] ON [__mj].[GraphLink] ([RecordID]);',
                'CREATE UNIQUE NONCLUSTERED INDEX [IDX_AUTO_MJ_SOFTPK_Sample] ON [__mj].[Sample] ([ID]);',
                'CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graphlink_recordid" ON __mj."GraphLink" ("RecordID");',
                'CREATE INDEX IDX_PLAIN_UNQUOTED ON __mj.Sample (Code);',
            ].join('\n');

            expect(gen.RunExtractGeneratedIndexNames(sql)).toEqual([
                'IDX_AUTO_MJ_FKEY_GraphLink_RecordID',
                'IDX_AUTO_MJ_SOFTPK_Sample',
                'idx_auto_mj_fkey_graphlink_recordid',
                'IDX_PLAIN_UNQUOTED',
            ]);
        });

        it('returns true when a generated FK index is absent from the database catalog and false once present', async () => {
            const gen = new TestableSQLCodeGen();
            gen.DBProvider = new SQLServerCodeGenProvider();

            const entity = makeFakeEntity('__mj', 'GraphLink');
            const pool: CodeGenConnection = {
                query: vi.fn().mockResolvedValue({
                    recordset: [
                        {
                            schema_name: '__mj',
                            table_name: 'GraphLink',
                            index_name: 'IDX_AUTO_MJ_FKEY_GraphLink_EntityID',
                        },
                    ],
                }),
            } as unknown as CodeGenConnection;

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
