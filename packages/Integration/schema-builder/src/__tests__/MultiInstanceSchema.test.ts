import { describe, it, expect } from 'vitest';
import { DDLGenerator as SchemaEngineDDLGenerator } from '@memberjunction/schema-engine';
import { SchemaBuilder } from '../SchemaBuilder.js';
import { SchemaEvolution } from '../SchemaEvolution.js';
import { SoftFKConfigEmitter } from '../SoftFKConfigEmitter.js';
import { STANDARD_COLUMN_DESCRIPTIONS } from '../DDLGenerator.js';
import type { ExistingTableInfo, SchemaBuilderInput, SourceObjectInfo, SourceSchemaInfo, TargetColumnConfig, TargetTableConfig } from '../interfaces.js';

const INSTANCE_COL = '__mj_integration_InstanceCode';

describe('Multi-instance schema-builder & SchemaEngine DDL', () => {
    it('includes __mj_integration_InstanceCode in STANDARD_COLUMN_DESCRIPTIONS', () => {
        expect((STANDARD_COLUMN_DESCRIPTIONS as Record<string, string>)[INSTANCE_COL]).toBeTruthy();
    });

    it('SchemaEngine DDLGenerator honors SoftPrimaryKeyIndexColumns order while keeping the index non-unique', () => {
        const ddl = new SchemaEngineDDLGenerator();
        const sql = ddl.GenerateCreateTable({
            SchemaName: 'rasa',
            TableName: 'Blast',
            EntityName: 'Rasa Blasts',
            Columns: [
                { Name: 'id', Type: 'integer', IsNullable: true },
                { Name: 'name', Type: 'string', IsNullable: true, MaxLength: 255 },
            ],
            AdditionalColumns: [
                { Name: INSTANCE_COL, Type: 'string', RawSqlType: 'NVARCHAR(50)', IsNullable: true },
            ],
            SoftPrimaryKeys: ['id', INSTANCE_COL],
            SoftPrimaryKeyIndexColumns: [INSTANCE_COL, 'id'],
        }, 'sqlserver');

        expect(sql).toContain('[IX_rasa_Blast_PK]');
        expect(sql).toContain('([__mj_integration_InstanceCode], [id])');
        expect(sql).not.toContain('CREATE UNIQUE INDEX');
    });

    it('SchemaBuilder emits __mj_integration_InstanceCode column, leading-column non-unique PK index, and idempotent SchemaInfo DDL', () => {
        const sourceSchema: SourceSchemaInfo = {
            Objects: [
                {
                    ExternalName: 'Blast',
                    ExternalLabel: 'Blasts',
                    Fields: [
                        { Name: 'id', Label: 'ID', SourceType: 'integer', IsRequired: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: true, IsForeignKey: false, ForeignKeyTarget: null },
                        { Name: 'name', Label: 'Name', SourceType: 'string', IsRequired: false, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: false, IsForeignKey: false, ForeignKeyTarget: null },
                    ],
                    PrimaryKeyFields: ['id'],
                    Relationships: [],
                },
            ],
        };

        const targetConfigs: TargetTableConfig[] = [
            {
                SourceObjectName: 'Blast',
                SchemaName: 'rasa_bluecypress',
                TableName: 'Blast',
                EntityName: 'Rasa Blue Cypress: Blasts',
                PrimaryKeyFields: ['id', INSTANCE_COL],
                Columns: [
                    { SourceFieldName: 'id', TargetColumnName: 'id', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'name', TargetColumnName: 'name', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
                ],
                SoftForeignKeys: [],
            },
        ];

        const input: SchemaBuilderInput = {
            SourceSchema: sourceSchema,
            TargetConfigs: targetConfigs,
            Platform: 'sqlserver',
            MJVersion: '6.3.0',
            SourceType: 'rasa',
            AdditionalSchemaInfoPath: 'config/additionalSchemaInfo.json',
            MigrationsDir: 'migrations/rsu',
            MetadataDir: 'metadata',
            ExistingTables: [],
            EntitySettingsForTargets: {},
            SchemaInfoPrefixes: {
                rasa_bluecypress: 'Rasa Blue Cypress: ',
            },
        };

        const builder = new SchemaBuilder();
        const out = builder.BuildSchema(input);
        expect(out.Errors).toEqual([]);
        const sql = out.MigrationFiles[0].Content;
        expect(sql).toContain('[__mj_integration_InstanceCode] NVARCHAR(50) NULL');
        expect(sql).toContain('([__mj_integration_InstanceCode], [id])');
        expect(sql).toContain('[SchemaInfo]');
        expect(sql).toContain('rasa_bluecypress');
        expect(sql).toContain('Rasa Blue Cypress: ');

        const pgOut = builder.BuildSchema({ ...input, Platform: 'postgresql' });
        expect(pgOut.Errors).toEqual([]);
        const pgSql = pgOut.MigrationFiles[0].Content;
        expect(pgSql).toContain('"__mj_integration_InstanceCode" VARCHAR(50) NULL');
        expect(pgSql).toContain('("__mj_integration_InstanceCode", "id")');
        expect(pgSql).toContain('ON CONFLICT ("SchemaName") DO NOTHING');
    });

    it('SoftFKConfigEmitter ignores __mj_integration_InstanceCode when choosing TargetFieldName even if placed first', () => {
        const emitter = new SoftFKConfigEmitter();
        const sourceSchema: SourceSchemaInfo = {
            Objects: [
                {
                    ExternalName: 'Blast',
                    ExternalLabel: 'Blasts',
                    Fields: [],
                    PrimaryKeyFields: ['id'],
                    Relationships: [],
                },
                {
                    ExternalName: 'BlastAction',
                    ExternalLabel: 'Blast Actions',
                    Fields: [],
                    PrimaryKeyFields: ['id'],
                    Relationships: [{ FieldName: 'blast_id', TargetObject: 'Blast', TargetField: 'id' }],
                },
            ],
        };
        const configs: TargetTableConfig[] = [
            {
                SourceObjectName: 'Blast',
                SchemaName: 'rasa',
                TableName: 'Blast',
                EntityName: 'Blasts',
                PrimaryKeyFields: [INSTANCE_COL, 'id'],
                Columns: [{ SourceFieldName: 'id', TargetColumnName: 'id', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null }],
                SoftForeignKeys: [],
            },
            {
                SourceObjectName: 'BlastAction',
                SchemaName: 'rasa',
                TableName: 'BlastAction',
                EntityName: 'Blast Actions',
                PrimaryKeyFields: [INSTANCE_COL, 'id'],
                Columns: [
                    { SourceFieldName: 'id', TargetColumnName: 'id', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'blast_id', TargetColumnName: 'blast_id', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
                ],
                SoftForeignKeys: [],
            },
        ];

        const fks = emitter.GenerateConfigEntries(sourceSchema, configs);
        expect(fks).toHaveLength(1);
        expect(fks[0].TargetFieldName).toBe('id');
    });

    it('SchemaEvolution is widen-only: never narrows NVARCHAR(500) -> NVARCHAR(100) or BIGINT -> INT', () => {
        const evo = new SchemaEvolution();
        const src: SourceObjectInfo = {
            ExternalName: 'Contact',
            ExternalLabel: 'Contacts',
            Fields: [],
            PrimaryKeyFields: ['id'],
            Relationships: [],
        };
        const makeCol = (name: string, sqlType: string, maxLength: number | null = null): TargetColumnConfig => ({
            SourceFieldName: name,
            TargetColumnName: name,
            TargetSqlType: sqlType,
            IsNullable: true,
            MaxLength: maxLength,
            Precision: null,
            Scale: null,
            DefaultValue: null,
        });
        const existing: ExistingTableInfo = {
            SchemaName: 'rasa',
            TableName: 'Contact',
            Columns: [
                { Name: 'id', SqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null },
                { Name: 'notes', SqlType: 'NVARCHAR(500)', IsNullable: true, MaxLength: 500, Precision: null, Scale: null },
                { Name: 'count_total', SqlType: 'BIGINT', IsNullable: true, MaxLength: null, Precision: null, Scale: null },
                { Name: 'wide_bio', SqlType: 'NVARCHAR(MAX)', IsNullable: true, MaxLength: -1, Precision: null, Scale: null },
                ...Object.keys(STANDARD_COLUMN_DESCRIPTIONS).map(n => ({
                    Name: n, SqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null,
                })),
                { Name: INSTANCE_COL, SqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null },
            ],
        };
        const target: TargetTableConfig = {
            SourceObjectName: 'Contact',
            SchemaName: 'rasa',
            TableName: 'Contact',
            EntityName: 'Contacts',
            PrimaryKeyFields: ['id', INSTANCE_COL],
            Columns: [
                makeCol('id', 'INT'),
                makeCol('notes', 'NVARCHAR(100)', 100),
                makeCol('count_total', 'INT'),
                makeCol('wide_bio', 'NVARCHAR(255)', 255),
            ],
            SoftForeignKeys: [],
        };

        const diff = evo.DiffSchema(src, target, existing, 'sqlserver');
        expect(diff.ModifiedColumns).toEqual([]);
        expect(diff.Warnings.length).toBe(3);
        expect(diff.Warnings.every(w => /narrow/i.test(w))).toBe(true);
    });

    it('SchemaEvolution caps added non-PK columns when SQL Server in-row byte budget would overflow', () => {
        const evo = new SchemaEvolution();
        const src: SourceObjectInfo = {
            ExternalName: 'Wide',
            ExternalLabel: 'Wide',
            Fields: [],
            PrimaryKeyFields: ['id'],
            Relationships: [],
        };
        const existingCols: ExistingTableInfo['Columns'] = [
            { Name: 'id', SqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null },
            ...Object.keys(STANDARD_COLUMN_DESCRIPTIONS).map(n => ({
                Name: n, SqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null,
            })),
            { Name: INSTANCE_COL, SqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null },
        ];
        // Existing table already has 250 NVARCHAR(255) columns (~6000 bytes in-row pointers/data)
        const targetCols: TargetColumnConfig[] = [
            { SourceFieldName: 'id', TargetColumnName: 'id', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
        ];
        for (let i = 0; i < 250; i++) {
            existingCols.push({ Name: `e_${i}`, SqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null });
            targetCols.push({ SourceFieldName: `e_${i}`, TargetColumnName: `e_${i}`, TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null });
        }
        // Account B adds 200 more NVARCHAR(255) columns — would blow SQL Server's 8060-byte in-row limit!
        for (let i = 0; i < 200; i++) {
            targetCols.push({ SourceFieldName: `n_${i}`, TargetColumnName: `n_${i}`, TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null });
        }

        const diff = evo.DiffSchema(
            src,
            { SourceObjectName: 'Wide', SchemaName: 'crm', TableName: 'Wide', EntityName: 'Wide', PrimaryKeyFields: ['id'], Columns: targetCols, SoftForeignKeys: [] },
            { SchemaName: 'crm', TableName: 'Wide', Columns: existingCols },
            'sqlserver',
        );
        expect(diff.AddedColumns.length).toBeLessThan(200);
        expect(diff.DeferredColumns).toBeDefined();
        expect(diff.DeferredColumns!.length).toBe(200 - diff.AddedColumns.length);
        const addedNames = new Set(diff.AddedColumns.map(c => c.TargetColumnName));
        expect(diff.DeferredColumns!.every(name => !addedNames.has(name))).toBe(true);
        expect(diff.Warnings.some(w => /in-row|CustomOverflow/i.test(w))).toBe(true);
    });
});
