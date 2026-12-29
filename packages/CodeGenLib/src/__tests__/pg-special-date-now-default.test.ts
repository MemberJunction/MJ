import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, Metadata } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { ManageMetadataBase, ValidatorResult } from '../Database/manage-metadata';
import { EntitySubClassGeneratorBase } from '../Misc/entity_subclasses_codegen';
import type { CodeGenConnection, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { configInfo, type ConfigInfo } from '../Config/config';

type EnsureSpecialDateFn = (
    pool: CodeGenConnection,
    entity: { SchemaName: string; BaseTable: string },
    fieldName: string,
    currentFieldData: { DATA_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null } | undefined,
    allowNull: boolean,
) => Promise<boolean>;

describe('PostgreSQL CodeGen TIMESTAMPTZ NOW() defaults and timestamps (Finding 1386)', () => {
    let origDbPlatform: ConfigInfo['dbPlatform'];
    let origSQLOutput: ConfigInfo['SQLOutput'];

    beforeEach(() => {
        origDbPlatform = configInfo.dbPlatform;
        origSQLOutput = configInfo.SQLOutput;
        configInfo.SQLOutput = {
            enabled: false,
            folderPath: '',
            omitRecurringScriptsFromLog: true,
            appendToFile: false,
            convertCoreSchemaToFlywayMigrationFile: false,
            fileName: '',
        };
        ManageMetadataBase.generatedValidators.length = 0;
    });

    afterEach(() => {
        configInfo.dbPlatform = origDbPlatform;
        configInfo.SQLOutput = origSQLOutput;
        ManageMetadataBase.generatedValidators.length = 0;
        vi.restoreAllMocks();
    });

    it('returns bare NOW() from ManageMetadataBase.utcNow() on PostgreSQL and GETUTCDATE() on SQL Server', () => {
        const pgMeta = new ManageMetadataBase();
        Reflect.set(pgMeta, '_dbProvider', new PostgreSQLCodeGenProvider());
        const readUtcNow = (mm: ManageMetadataBase) => (Reflect.get(mm, 'utcNow') as () => string).call(mm);
        expect(readUtcNow(pgMeta)).toBe('NOW()');

        const ssMeta = new ManageMetadataBase();
        Reflect.set(ssMeta, '_dbProvider', new SQLServerCodeGenProvider());
        expect(readUtcNow(ssMeta)).toBe('GETUTCDATE()');
    });

    it('accepts PG COLUMN_DEFAULT "now()" without dropping or recreating the default constraint', async () => {
        const mm = new ManageMetadataBase();
        Reflect.set(mm, '_dbProvider', new PostgreSQLCodeGenProvider());
        const executedSQL: string[] = [];
        Reflect.set(mm, 'logSQLAndExecute', async (_pool: unknown, sqlText: string) => {
            executedSQL.push(sqlText);
            return { recordset: [] };
        });

        const ensureSpecialDate = Reflect.get(mm, 'ensureSpecialDateFieldExistsAndHasCorrectDefaultValue') as EnsureSpecialDateFn;
        const pool = { Dialect: new PostgreSQLDialect() } as unknown as CodeGenConnection;

        for (const pgDefault of ['now()', '(now())']) {
            executedSQL.length = 0;
            const ok = await ensureSpecialDate.call(
                mm,
                pool,
                { SchemaName: '__mj', BaseTable: 'TestEntity' },
                '__mj_CreatedAt',
                {
                    DATA_TYPE: 'timestamp with time zone',
                    IS_NULLABLE: 'NO',
                    COLUMN_DEFAULT: pgDefault,
                },
                false,
            );
            expect(ok).toBe(true);
            expect(executedSQL).toHaveLength(0);
        }
    });

    it('rewrites legacy AT TIME ZONE default expressions to bare DEFAULT NOW() on PostgreSQL', async () => {
        const mm = new ManageMetadataBase();
        Reflect.set(mm, '_dbProvider', new PostgreSQLCodeGenProvider());
        const executedSQL: string[] = [];
        Reflect.set(mm, 'logSQLAndExecute', async (_pool: unknown, sqlText: string) => {
            executedSQL.push(sqlText);
            return { recordset: [] };
        });

        const ensureSpecialDate = Reflect.get(mm, 'ensureSpecialDateFieldExistsAndHasCorrectDefaultValue') as EnsureSpecialDateFn;
        const pool = { Dialect: new PostgreSQLDialect() } as unknown as CodeGenConnection;

        const ok = await ensureSpecialDate.call(
            mm,
            pool,
            { SchemaName: '__mj', BaseTable: 'TestEntity' },
            '__mj_UpdatedAt',
            {
                DATA_TYPE: 'timestamp with time zone',
                IS_NULLABLE: 'NO',
                COLUMN_DEFAULT: "timezone('utc'::text, now())",
            },
            false,
        );
        expect(ok).toBe(true);
        expect(executedSQL).toHaveLength(2);
        expect(executedSQL[0]).toContain('DROP DEFAULT');
        expect(executedSQL[1]).toContain('ALTER TABLE "__mj"."TestEntity" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW()');
        expect(executedSQL[1]).not.toContain('AT TIME ZONE');
    });

    it('creates missing __mj_CreatedAt column on PG with TIMESTAMPTZ NOT NULL DEFAULT NOW()', async () => {
        const mm = new ManageMetadataBase();
        Reflect.set(mm, '_dbProvider', new PostgreSQLCodeGenProvider());
        const executedSQL: string[] = [];
        Reflect.set(mm, 'logSQLAndExecute', async (_pool: unknown, sqlText: string) => {
            executedSQL.push(sqlText);
            return { recordset: [] };
        });

        const ensureSpecialDate = Reflect.get(mm, 'ensureSpecialDateFieldExistsAndHasCorrectDefaultValue') as EnsureSpecialDateFn;
        const pool = { Dialect: new PostgreSQLDialect() } as unknown as CodeGenConnection;

        const ok = await ensureSpecialDate.call(
            mm,
            pool,
            { SchemaName: '__mj', BaseTable: 'TestEntity' },
            '__mj_CreatedAt',
            undefined,
            false,
        );
        expect(ok).toBe(true);
        expect(executedSQL).toHaveLength(1);
        expect(executedSQL[0]).toContain('ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()');
        expect(executedSQL[0]).not.toContain('AT TIME ZONE');
    });

    it('emits GeneratedAt = NOW() on PostgreSQL validator INSERT and UPDATE instead of AT TIME ZONE', async () => {
        configInfo.dbPlatform = 'postgresql';
        const executedStatements: string[] = [];
        const pool: CodeGenConnection = {
            Dialect: new PostgreSQLDialect(),
            query: async (sql: string): Promise<CodeGenQueryResult> => {
                executedStatements.push(sql);
                return { recordset: [] };
            },
            queryWithParams: async (sql: string): Promise<CodeGenQueryResult> => {
                executedStatements.push(sql);
                return { recordset: [] };
            },
            beginTransaction: async () => ({
                commit: async () => {},
                rollback: async () => {},
            }),
        };

        vi.spyOn(Metadata.prototype, 'EntityByName').mockImplementation((name: string) => {
            if (name === 'MJ: Entity Fields') {
                return { ID: '11111111-1111-1111-1111-111111111111' } as EntityInfo;
            }
            if (name === 'MJ: Entities') {
                return { ID: '22222222-2222-2222-2222-222222222222' } as EntityInfo;
            }
            return null as unknown as EntityInfo;
        });

        const entity = {
            ID: 'EEEEEEEE-EEEE-EEEE-EEEE-EEEEEEEEEEEE',
            Name: 'Customer',
            Fields: [{ ID: 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', Name: 'Age', IsVirtual: false } as unknown as EntityFieldInfo],
        } as unknown as EntityInfo;

        const insertVal = new ValidatorResult();
        insertVal.entityName = 'Customer';
        insertVal.fieldName = 'Age';
        insertVal.functionName = 'ValidateAgeInsert';
        insertVal.functionText = 'return value >= 0;';
        insertVal.functionDescription = 'Validates Age >= 0';
        insertVal.sourceCheckConstraint = 'Age >= 0';
        insertVal.aiModelID = 'MMMMMMMM-MMMM-MMMM-MMMM-MMMMMMMMMMMM';
        insertVal.generatedCodeId = '';
        insertVal.wasGenerated = true;
        insertVal.success = true;

        const updateVal = new ValidatorResult();
        updateVal.entityName = 'Customer';
        updateVal.fieldName = 'Age';
        updateVal.functionName = 'ValidateAgeUpdate';
        updateVal.functionText = 'return value >= 18;';
        updateVal.functionDescription = 'Validates Age >= 18';
        updateVal.sourceCheckConstraint = 'Age >= 18';
        updateVal.aiModelID = 'MMMMMMMM-MMMM-MMMM-MMMM-MMMMMMMMMMMM';
        updateVal.generatedCodeId = '99999999-9999-9999-9999-999999999999';
        updateVal.wasGenerated = true;
        updateVal.success = true;

        ManageMetadataBase.generatedValidators.push(insertVal, updateVal);

        const generator = new EntitySubClassGeneratorBase();
        const code = await generator.LogAndGenerateValidateFunction(pool, entity, false);
        expect(code).toBeTruthy();
        expect(executedStatements).toHaveLength(1);
        expect(executedStatements[0]).toContain('"GeneratedAt"=NOW()');
        expect(executedStatements[0]).toContain("'Approved'");
        expect(executedStatements[0]).toContain('VALUES');
        expect(executedStatements[0]).toContain('NOW()');
        expect(executedStatements[0]).not.toContain('AT TIME ZONE');
    });

    it('keeps GETUTCDATE() for GeneratedAt when Dialect is SQLServerDialect', async () => {
        configInfo.dbPlatform = 'sqlserver';
        const executedStatements: string[] = [];
        const pool: CodeGenConnection = {
            Dialect: new SQLServerDialect(),
            query: async (sql: string): Promise<CodeGenQueryResult> => {
                executedStatements.push(sql);
                return { recordset: [] };
            },
            queryWithParams: async (sql: string): Promise<CodeGenQueryResult> => {
                executedStatements.push(sql);
                return { recordset: [] };
            },
            beginTransaction: async () => ({
                commit: async () => {},
                rollback: async () => {},
            }),
        };

        vi.spyOn(Metadata.prototype, 'EntityByName').mockImplementation((name: string) => {
            if (name === 'MJ: Entity Fields') {
                return { ID: '11111111-1111-1111-1111-111111111111' } as EntityInfo;
            }
            return null as unknown as EntityInfo;
        });

        const entity = {
            ID: 'EEEEEEEE-EEEE-EEEE-EEEE-EEEEEEEEEEEE',
            Name: 'Customer',
            Fields: [{ ID: 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', Name: 'Age', IsVirtual: false } as unknown as EntityFieldInfo],
        } as unknown as EntityInfo;

        const v = new ValidatorResult();
        v.entityName = 'Customer';
        v.fieldName = 'Age';
        v.functionName = 'ValidateAge';
        v.functionText = 'return value >= 0;';
        v.functionDescription = 'Validates Age';
        v.sourceCheckConstraint = 'Age >= 0';
        v.aiModelID = 'MMMMMMMM-MMMM-MMMM-MMMM-MMMMMMMMMMMM';
        v.generatedCodeId = '99999999-9999-9999-9999-999999999999';
        v.wasGenerated = true;
        v.success = true;
        ManageMetadataBase.generatedValidators.push(v);

        await new EntitySubClassGeneratorBase().LogAndGenerateValidateFunction(pool, entity, false);
        expect(executedStatements).toHaveLength(1);
        expect(executedStatements[0]).toContain('[GeneratedAt]=GETUTCDATE()');
    });
});
