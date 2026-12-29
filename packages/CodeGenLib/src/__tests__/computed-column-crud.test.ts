/**
 * Tests that CodeGen excludes IsComputed (PostgreSQL GENERATED ALWAYS / SQL Server computed)
 * columns from spCreate/spUpdate INSERT/UPDATE column and value lists, and defaults
 * AllowUpdateAPI to false for computed columns (#7578).
 */
import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, EntityFieldInfo } from '@memberjunction/core';

vi.mock('../Config/config', () => ({
    configInfo: {
        mjCoreSchema: '__mj',
        dbDatabase: 'TestDB',
        dbHost: 'localhost',
        dbPort: 5432,
        codeGenLogin: 'testuser',
        codeGenPassword: 'testpassword',
        dbTrustServerCertificate: true,
        trackUserAuditColumns: false,
        excludeSchemas: [],
        includeSchemas: [],
    },
    mj_core_schema: () => '__mj',
    MjCoreSchema: () => '__mj',
    getSettingValue: () => undefined,
    GetSettingValue: () => undefined,
}));

import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';

function createEntityWithComputedColumn(): EntityInfo {
    const rawFields = [
        {
            ID: 'f1',
            EntityID: 'ent-session-1',
            Name: 'ID',
            Type: 'uniqueidentifier',
            Length: 16,
            IsPrimaryKey: true,
            AllowsNull: false,
            AllowUpdateAPI: false,
            IsVirtual: false,
            IsComputed: false,
            AutoIncrement: false,
            DefaultValue: 'gen_random_uuid()',
        },
        {
            ID: 'f2',
            EntityID: 'ent-session-1',
            Name: 'Title',
            Type: 'nvarchar',
            Length: 200,
            IsPrimaryKey: false,
            AllowsNull: false,
            AllowUpdateAPI: true,
            IsVirtual: false,
            IsComputed: false,
            AutoIncrement: false,
            DefaultValue: '',
        },
        // Postgres GENERATED ALWAYS AS (...) STORED column: IsVirtual=false, IsComputed=true.
        // Even if existing metadata mistakenly has AllowUpdateAPI=true (or a non-NULL default),
        // CodeGen must never write it in INSERT/UPDATE.
        {
            ID: 'f3',
            EntityID: 'ent-session-1',
            Name: 'DurationSeconds',
            Type: 'int',
            Length: 4,
            IsPrimaryKey: false,
            AllowsNull: true,
            AllowUpdateAPI: true,
            IsVirtual: false,
            IsComputed: true,
            AutoIncrement: false,
            DefaultValue: '0',
        },
    ];
    return new EntityInfo({
        ID: 'ent-session-1',
        Name: 'App: Call Sessions',
        SchemaName: 'app_calls',
        BaseTable: 'CallSession',
        BaseTableCodeName: 'CallSession',
        BaseView: 'vwCallSessions',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowAllRowsAPI: true,
        TrackRecordChanges: false,
        AuditRecordAccess: false,
        spCreateGenerated: true,
        spUpdateGenerated: true,
        spDeleteGenerated: true,
        BaseViewGenerated: true,
        EntityFields: rawFields,
    });
}

describe('Computed / GENERATED columns excluded from CRUD SQL (#7578)', () => {
    describe('PostgreSQLCodeGenProvider', () => {
        const provider = new PostgreSQLCodeGenProvider();

        it('excludes IsComputed fields from GenerateInsertFieldString (columns and values)', () => {
            const entity = createEntityWithComputedColumn();
            const cols = provider.GenerateInsertFieldString(entity, entity.Fields, '', true);
            const vals = provider.GenerateInsertFieldString(entity, entity.Fields, 'p_', true);

            expect(cols).toContain('"Title"');
            expect(cols).not.toContain('DurationSeconds');
            expect(vals).toContain('p_title');
            expect(vals).not.toContain('p_durationseconds');
            expect(vals).not.toContain('p_durationseconds_clear');
        });

        it('excludes IsComputed fields from GenerateUpdateFieldString', () => {
            const entity = createEntityWithComputedColumn();
            const setClause = provider.GenerateUpdateFieldString(entity.Fields, entity);

            expect(setClause).toContain('"Title"');
            expect(setClause).not.toContain('DurationSeconds');
            expect(setClause).not.toContain('p_durationseconds');
            expect(setClause).not.toContain('p_durationseconds_clear');
        });

        it('omits IsComputed columns from generated spCreate and spUpdate routines', () => {
            const entity = createEntityWithComputedColumn();
            const createSql = provider.generateCRUDCreate(entity);
            const updateSql = provider.generateCRUDUpdate(entity);

            expect(createSql).not.toContain('DurationSeconds');
            expect(createSql).not.toContain('p_durationseconds');
            expect(updateSql).not.toContain('DurationSeconds');
            expect(updateSql).not.toContain('p_durationseconds');
        });

        it('defaults AllowUpdateAPI to FALSE for IsComputed columns in getPendingEntityFieldsSQL', () => {
            const sql = provider.getPendingEntityFieldsSQL('__mj');
            expect(sql).toMatch(/sf\."IsComputed"\s*<>\s*0\s+THEN\s+FALSE|sf\."IsVirtual"\s*<>\s*0\s+OR\s+sf\."IsComputed"\s*<>\s*0\s+THEN\s+FALSE/i);
        });

        it('heals AllowUpdateAPI to FALSE for computed columns in spUpdateExistingEntityFieldsFromSchema', () => {
            const sql = BuildMetadataSupportObjectsSQL('__mj');
            expect(sql).toMatch(/new_is_computed.*THEN\s+FALSE/i);
        });

        it('marks PostgreSQL generated columns as IsVirtual=1 alongside IsComputed=1 in vwSQLColumnsAndEntityFields', () => {
            const sql = BuildMetadataSupportObjectsSQL('__mj');
            const view = sql.slice(sql.indexOf('CREATE VIEW __mj."vwSQLColumnsAndEntityFields"'));
            expect(view).toContain(`CASE WHEN bt_a.attnum IS NULL OR COALESCE(bt_a.attgenerated, '') <> '' THEN 1 ELSE 0 END AS "IsVirtual"`);
        });
    });

    describe('SQLServerCodeGenProvider', () => {
        const provider = new SQLServerCodeGenProvider();

        it('excludes IsComputed fields from GenerateInsertFieldString and GenerateUpdateFieldString', () => {
            const entity = createEntityWithComputedColumn();
            const cols = provider.GenerateInsertFieldString(entity, entity.Fields, '', true);
            const vals = provider.GenerateInsertFieldString(entity, entity.Fields, '@', true);
            const setClause = provider.GenerateUpdateFieldString(entity.Fields, entity);

            expect(cols).toContain('[Title]');
            expect(cols).not.toContain('DurationSeconds');
            expect(vals).not.toContain('@DurationSeconds');
            expect(setClause).not.toContain('DurationSeconds');
            expect(setClause).not.toContain('@DurationSeconds');
        });

        it('defaults AllowUpdateAPI to 0 for IsComputed columns in getPendingEntityFieldsSQL', () => {
            const sql = provider.getPendingEntityFieldsSQL('__mj');
            expect(sql).toMatch(/sf\.IsComputed\s*=\s*1/i);
        });
    });
});
