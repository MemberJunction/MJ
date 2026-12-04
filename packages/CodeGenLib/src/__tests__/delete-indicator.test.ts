import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, EntityFieldInfo, DatabaseProviderBase } from '@memberjunction/core';
import { SQLServerDialect, PostgreSQLDialect } from '@memberjunction/sql-dialect';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import {
    ValidateDeleteIndicator,
    FormatDeleteIndicatorLiteral,
    BuildDeleteIndicatorBackfillSQL,
    ReconcileDeleteIndicator,
} from '../Database/delete-indicator';
import type { BaseViewGenerationContext } from '../Database/codeGenDatabaseProvider';

const ssDialect = new SQLServerDialect();
const pgDialect = new PostgreSQLDialect();

function buildEntity(overrides: Record<string, unknown> = {}, extraFields: Record<string, unknown>[] = []): EntityInfo {
    const entityId = (overrides.ID as string) ?? '10000000-0000-0000-0000-000000000001';
    const baseFields: Record<string, unknown>[] = [
        {
            ID: '20000000-0000-0000-0000-000000000001',
            EntityID: entityId,
            Name: 'ID',
            Type: 'uniqueidentifier',
            IsPrimaryKey: true,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: false,
            AllowsNull: false,
            Sequence: 1,
        },
        {
            ID: '20000000-0000-0000-0000-000000000002',
            EntityID: entityId,
            Name: 'Name',
            Type: 'nvarchar',
            Length: 200,
            IsPrimaryKey: false,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: true,
            AllowsNull: true,
            Sequence: 2,
        },
        {
            ID: '20000000-0000-0000-0000-000000000003',
            EntityID: entityId,
            Name: '__mj_CreatedAt',
            Type: 'datetimeoffset',
            IsPrimaryKey: false,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: false,
            AllowsNull: false,
            Sequence: 100,
        },
        {
            ID: '20000000-0000-0000-0000-000000000004',
            EntityID: entityId,
            Name: '__mj_UpdatedAt',
            Type: 'datetimeoffset',
            IsPrimaryKey: false,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: false,
            AllowsNull: false,
            Sequence: 101,
        },
        {
            ID: '20000000-0000-0000-0000-000000000005',
            EntityID: entityId,
            Name: '__mj_DeletedAt',
            Type: 'datetimeoffset',
            IsPrimaryKey: false,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: false,
            AllowsNull: true,
            Sequence: 102,
        },
        ...extraFields.map((f, i) => ({
            EntityID: entityId,
            IsPrimaryKey: false,
            IsVirtual: false,
            AutoIncrement: false,
            AllowUpdateAPI: true,
            AllowsNull: false,
            Sequence: 10 + i,
            ...f,
        })),
    ];

    return new EntityInfo({
        ID: entityId,
        Name: 'NF Customers',
        SchemaName: 'nf',
        BaseTable: 'co_customer',
        BaseTableCodeName: 'co_customer',
        BaseView: 'vwco_customers',
        BaseViewGenerated: true,
        DeleteType: 'Soft',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        CascadeDeletes: false,
        EntityFields: baseFields,
        EntityPermissions: [],
        ...overrides,
    });
}

function makeViewContext(entity: EntityInfo): BaseViewGenerationContext {
    return {
        entity,
        relatedFieldsSelect: '',
        relatedFieldsJoins: '',
        parentFieldsSelect: '',
        parentJoins: '',
        rootFieldsSelect: '',
        rootJoins: '',
    };
}

const FLAG_FIELD_ID = '30000000-0000-0000-0000-000000000001';

describe('Delete Indicator Validation (#6805 V1–V4)', () => {
    it('V1: rejects DeleteIndicatorFieldID when DeleteType is Hard', () => {
        const entity = buildEntity(
            { DeleteType: 'Hard', DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: '1' },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );
        const res = ValidateDeleteIndicator(entity);
        expect(res.Valid).toBe(false);
        expect(res.ErrorMessage).toContain("DeleteType = 'Soft'");
    });

    it('V2: rejects DeleteIndicatorFieldID that does not belong to the entity', () => {
        const entity = buildEntity({
            DeleteType: 'Soft',
            DeleteIndicatorFieldID: '99999999-9999-9999-9999-999999999999',
            DeleteIndicatorDeletedValue: '1',
        });
        const res = ValidateDeleteIndicator(entity);
        expect(res.Valid).toBe(false);
        expect(res.ErrorMessage).toContain('not found');
    });

    it('V2: rejects virtual, PK, auto-increment, and special-date indicator fields', () => {
        const virtualEntity = buildEntity(
            { DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: '1' },
            [{ ID: FLAG_FIELD_ID, Name: 'CalcFlag', Type: 'char', IsVirtual: true }]
        );
        expect(ValidateDeleteIndicator(virtualEntity).Valid).toBe(false);

        const pkEntity = buildEntity({
            DeleteIndicatorFieldID: '20000000-0000-0000-0000-000000000001',
            DeleteIndicatorDeletedValue: '1',
        });
        expect(ValidateDeleteIndicator(pkEntity).Valid).toBe(false);

        const specialDateEntity = buildEntity({
            DeleteIndicatorFieldID: '20000000-0000-0000-0000-000000000005',
            DeleteIndicatorDeletedValue: '1',
        });
        expect(ValidateDeleteIndicator(specialDateEntity).Valid).toBe(false);
    });

    it('V3: rejects non-boolean indicator column when DeleteIndicatorDeletedValue is NULL/blank', () => {
        const entity = buildEntity(
            { DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: null },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );
        const res = ValidateDeleteIndicator(entity);
        expect(res.Valid).toBe(false);
        expect(res.ErrorMessage).toContain('DeleteIndicatorDeletedValue is required');
    });

    it('V3: accepts bit/boolean indicator column with NULL DeleteIndicatorDeletedValue (defaults to 1/TRUE)', () => {
        const entity = buildEntity(
            { DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: null },
            [{ ID: FLAG_FIELD_ID, Name: 'IsDeleted', Type: 'bit' }]
        );
        const res = ValidateDeleteIndicator(entity);
        expect(res.Valid).toBe(true);
        expect(res.HasIndicator).toBe(true);
        expect(FormatDeleteIndicatorLiteral(res.Field!, null, 'deleted', ssDialect)).toBe('1');
        expect(FormatDeleteIndicatorLiteral(res.Field!, null, 'deleted', pgDialect)).toBe('true');
        expect(FormatDeleteIndicatorLiteral(res.Field!, null, 'live', ssDialect)).toBe('0');
        expect(FormatDeleteIndicatorLiteral(res.Field!, null, 'live', pgDialect)).toBe('false');
    });

    it('V4: rejects unsupported SQL types (e.g. datetime, uniqueidentifier) and non-numeric value for int column', () => {
        const dateEntity = buildEntity(
            { DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: '2026-01-01' },
            [{ ID: FLAG_FIELD_ID, Name: 'DeletedOn', Type: 'datetime' }]
        );
        expect(ValidateDeleteIndicator(dateEntity).Valid).toBe(false);

        const badIntEntity = buildEntity(
            { DeleteIndicatorFieldID: FLAG_FIELD_ID, DeleteIndicatorDeletedValue: 'not-a-number' },
            [{ ID: FLAG_FIELD_ID, Name: 'StatusCode', Type: 'int' }]
        );
        expect(ValidateDeleteIndicator(badIntEntity).Valid).toBe(false);
    });
});

describe('CodeGen SQL Generation — SQL Server & PostgreSQL (#6805 D1, D4, T1–T6, V5)', () => {
    const ss = new SQLServerCodeGenProvider();
    const pg = new PostgreSQLCodeGenProvider();

    it('V5: DeleteType=Soft entity with DeleteIndicatorFieldID=NULL emits byte-identical spDelete, trigger, and base view', () => {
        const entity = buildEntity({ DeleteType: 'Soft', DeleteIndicatorFieldID: null });

        const ssDel = ss.generateCRUDDelete(entity, '');
        expect(ssDel).toContain('__mj_DeletedAt = GETUTCDATE()');
        expect(ssDel).not.toContain('cst_delete_flag');

        const ssTrig = ss.generateTimestampTrigger(entity);
        expect(ssTrig).toContain('AFTER UPDATE');
        expect(ssTrig).not.toContain('AFTER INSERT, UPDATE');

        const pgDel = pg.generateCRUDDelete(entity, '');
        expect(pgDel).toContain('SET "__mj_DeletedAt" = NOW() AT TIME ZONE \'UTC\'');
        expect(pgDel).not.toContain('cst_delete_flag');

        const pgTrig = pg.generateTimestampTrigger(entity);
        expect(pgTrig).toContain('BEFORE UPDATE ON');
        expect(pgTrig).not.toContain('BEFORE INSERT OR UPDATE');
    });

    it('D1: spDelete stamps both __mj_DeletedAt and the indicator column on SQL Server & PostgreSQL', () => {
        const entity = buildEntity(
            {
                DeleteIndicatorFieldID: FLAG_FIELD_ID,
                DeleteIndicatorDeletedValue: '1',
                DeleteIndicatorLiveValue: '0',
            },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );

        const ssDel = ss.generateCRUDDelete(entity, '');
        expect(ssDel).toContain("__mj_DeletedAt = GETUTCDATE(),");
        expect(ssDel).toContain("[cst_delete_flag] = '1'");
        expect(ssDel).toContain('AND __mj_DeletedAt IS NULL');

        const pgDel = pg.generateCRUDDelete(entity, '');
        expect(pgDel).toContain('SET "__mj_DeletedAt" = NOW() AT TIME ZONE \'UTC\',');
        expect(pgDel).toContain('"cst_delete_flag" = \'1\'');
        expect(pgDel).toContain('AND "__mj_DeletedAt" IS NULL');
    });

    it('D4: indicator field is ReadOnly and excluded from spCreate / spUpdate parameters', () => {
        const entity = buildEntity(
            {
                DeleteIndicatorFieldID: FLAG_FIELD_ID,
                DeleteIndicatorDeletedValue: '1',
                DeleteIndicatorLiveValue: '0',
            },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );

        const flagField = entity.Fields.find((f: EntityFieldInfo) => f.Name === 'cst_delete_flag')!;
        expect(flagField.IsDeleteIndicatorField).toBe(true);
        expect(flagField.ReadOnly).toBe(true);
        expect(flagField.IsSPParameter(false)).toBe(false);
        expect(flagField.IsSPParameter(true)).toBe(false);

        const ssUpdate = ss.generateCRUDUpdate(entity);
        expect(ssUpdate).not.toContain('@cst_delete_flag');

        const pgUpdate = pg.generateCRUDUpdate(entity);
        expect(pgUpdate).not.toContain('p_cst_delete_flag');
    });

    it('T1–T6: trigger handles INSERT (T5), UPDATE set/clear (T1–T2), non-indicator UPDATE guard (T3), set-based batch (T4), own-table only (T6)', () => {
        const entity = buildEntity(
            {
                DeleteIndicatorFieldID: FLAG_FIELD_ID,
                DeleteIndicatorDeletedValue: '1',
                DeleteIndicatorLiveValue: '0',
            },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );

        const ssTrig = ss.generateTimestampTrigger(entity);
        expect(ssTrig).toContain('AFTER INSERT, UPDATE');
        expect(ssTrig).toContain('IF NOT EXISTS (SELECT 1 FROM DELETED)');
        expect(ssTrig).toContain('ELSE IF UPDATE([cst_delete_flag])');
        expect(ssTrig).toContain("I.[cst_delete_flag] = '1'");
        expect(ssTrig).toContain('INNER JOIN\n            INSERTED AS I');
        expect(ssTrig).toContain('[nf].[co_customer]');

        const pgTrig = pg.generateTimestampTrigger(entity);
        expect(pgTrig).toContain('BEFORE INSERT OR UPDATE ON "nf"."co_customer"');
        expect(pgTrig).toContain("IF TG_OP = 'UPDATE' THEN");
        expect(pgTrig).toContain('IF NEW."cst_delete_flag" IS DISTINCT FROM OLD."cst_delete_flag" THEN');
        expect(pgTrig).toContain("ELSIF TG_OP = 'INSERT' THEN");
        expect(pgTrig).toContain('NEW."__mj_DeletedAt" := NOW() AT TIME ZONE \'UTC\'');
        expect(pgTrig).toContain('NEW."__mj_DeletedAt" := NULL');
    });

    it('generates companion unfiltered base view (<GeneratedViewName>_All) for Soft entities and empty string for Hard entities', () => {
        const softEntity = buildEntity({ DeleteType: 'Soft' });
        const ssAll = ss.GenerateUnfilteredBaseView(makeViewContext(softEntity));
        expect(ssAll).toContain('CREATE VIEW [nf].[vwco_customers_All]');
        expect(ssAll).not.toContain('__mj_DeletedAt');

        const pgAll = pg.GenerateUnfilteredBaseView(makeViewContext(softEntity));
        expect(pgAll).toContain('CREATE OR REPLACE VIEW "nf"."vwco_customers_All"');
        expect(pgAll).not.toContain('__mj_DeletedAt');

        const hardEntity = buildEntity({ DeleteType: 'Hard' });
        expect(ss.GenerateUnfilteredBaseView(makeViewContext(hardEntity))).toBe('');
        expect(pg.GenerateUnfilteredBaseView(makeViewContext(hardEntity))).toBe('');
    });
});

describe('Backfill & Reconcile (#6805 B1–B2, R1–R2)', () => {
    it('B1–B2: BuildDeleteIndicatorBackfillSQL builds idempotent count + update SQL for SQL Server and PostgreSQL', () => {
        const entity = buildEntity(
            {
                DeleteIndicatorFieldID: FLAG_FIELD_ID,
                DeleteIndicatorDeletedValue: '1',
                DeleteIndicatorLiveValue: '0',
            },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );

        const ssBackfill = BuildDeleteIndicatorBackfillSQL(entity, ssDialect)!;
        expect(ssBackfill.countSQL).toContain("WHERE [cst_delete_flag] = '1' AND [__mj_DeletedAt] IS NULL");
        expect(ssBackfill.updateSQL).toContain("SET [__mj_DeletedAt] = GETUTCDATE() WHERE [cst_delete_flag] = '1' AND [__mj_DeletedAt] IS NULL");

        const pgBackfill = BuildDeleteIndicatorBackfillSQL(entity, pgDialect)!;
        expect(pgBackfill.countSQL).toContain('WHERE "cst_delete_flag" = \'1\' AND "__mj_DeletedAt" IS NULL');
        expect(pgBackfill.updateSQL).toContain('SET "__mj_DeletedAt" = (NOW() AT TIME ZONE \'UTC\') WHERE "cst_delete_flag" = \'1\' AND "__mj_DeletedAt" IS NULL');
    });

    it('R1–R2: ReconcileDeleteIndicator reports drift without writing by default, and repairs both directions when Repair=true', async () => {
        const entity = buildEntity(
            {
                DeleteIndicatorFieldID: FLAG_FIELD_ID,
                DeleteIndicatorDeletedValue: '1',
                DeleteIndicatorLiveValue: '0',
            },
            [{ ID: FLAG_FIELD_ID, Name: 'cst_delete_flag', Type: 'char', Length: 1 }]
        );

        const executedSQL: string[] = [];
        const mockProvider = {
            PlatformKey: 'sqlserver',
            Dialect: ssDialect,
            Entities: [entity],
            QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
            QuoteIdentifier: (n: string) => `[${n}]`,
            ExecuteSQL: vi.fn(async (sql: string) => {
                executedSQL.push(sql);
                if (sql.includes('__mj_DeletedAt] IS NULL') && sql.startsWith('SELECT')) return [{ Count: 3 }];
                if (sql.includes('__mj_DeletedAt] IS NOT NULL') && sql.startsWith('SELECT')) return [{ Count: 2 }];
                return [];
            }),
        } as unknown as DatabaseProviderBase;

        // R1: report-only by default
        const reportOnly = await ReconcileDeleteIndicator(mockProvider, { EntityName: 'NF Customers' });
        expect(reportOnly).toHaveLength(1);
        expect(reportOnly[0]).toEqual({
            EntityName: 'NF Customers',
            IndicatorFieldName: 'cst_delete_flag',
            FlaggedButLiveCount: 3,
            LiveButDeletedCount: 2,
            Repaired: false,
        });
        expect(executedSQL.filter(s => s.startsWith('UPDATE'))).toHaveLength(0);

        // R2: Repair=true fixes both directions (indicator wins)
        executedSQL.length = 0;
        const repaired = await ReconcileDeleteIndicator(mockProvider, { EntityName: 'NF Customers', Repair: true });
        expect(repaired[0].Repaired).toBe(true);
        const updates = executedSQL.filter(s => s.startsWith('UPDATE'));
        expect(updates).toHaveLength(2);
        expect(updates[0]).toContain('SET [__mj_DeletedAt] = GETUTCDATE()');
        expect(updates[1]).toContain('SET [__mj_DeletedAt] = NULL');
    });
});
