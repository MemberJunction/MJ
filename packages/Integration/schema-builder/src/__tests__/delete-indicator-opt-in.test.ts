import { describe, it, expect } from 'vitest';
import { SchemaBuilder } from '../SchemaBuilder.js';
import type { SchemaBuilderInput } from '../interfaces.js';

function makeInput(enableDeleteIndicator?: boolean): SchemaBuilderInput {
    return {
        SourceSchema: { Objects: [] },
        TargetConfigs: [
            {
                SourceObjectName: 'co_customer',
                SchemaName: 'nf',
                TableName: 'co_customer',
                EntityName: 'NF Customers',
                PrimaryKeyFields: ['cst_key'],
                Columns: [
                    {
                        SourceFieldName: 'cst_key',
                        TargetColumnName: 'cst_key',
                        TargetSqlType: 'NVARCHAR(100)',
                        IsNullable: false,
                        MaxLength: 100,
                        Precision: null,
                        Scale: null,
                        DefaultValue: null,
                    },
                    {
                        SourceFieldName: 'cst_delete_flag',
                        TargetColumnName: 'cst_delete_flag',
                        TargetSqlType: 'CHAR(1)',
                        IsNullable: false,
                        MaxLength: 1,
                        Precision: null,
                        Scale: null,
                        DefaultValue: "'0'",
                    },
                ],
                SoftForeignKeys: [],
                DeleteIndicator: {
                    FieldName: 'cst_delete_flag',
                    DeletedValue: '1',
                    LiveValue: '0',
                },
            },
        ],
        Platform: 'sqlserver',
        MJVersion: '6.3.x',
        SourceType: 'NetForumFixture',
        AdditionalSchemaInfoPath: 'additionalSchemaInfo.json',
        MigrationsDir: 'migrations',
        MetadataDir: 'metadata',
        ExistingTables: [],
        EnableDeleteIndicator: enableDeleteIndicator,
    };
}

describe('SchemaBuilder opt-in DeleteIndicator metadata (#6805 E10)', () => {
    it('emits nothing by default when EnableDeleteIndicator is omitted or false', () => {
        const builder = new SchemaBuilder();
        const outDefault = builder.BuildSchema(makeInput(undefined));
        expect(outDefault.MetadataFiles).toHaveLength(0);

        const outFalse = builder.BuildSchema(makeInput(false));
        expect(outFalse.MetadataFiles).toHaveLength(0);
    });

    it('emits DeleteType=Soft + DeleteIndicator metadata when EnableDeleteIndicator is true', () => {
        const builder = new SchemaBuilder();
        const out = builder.BuildSchema(makeInput(true));
        const indicatorFile = out.MetadataFiles.find(f => f.FilePath.includes('soft-delete-indicators'));
        expect(indicatorFile).toBeDefined();
        const parsed = JSON.parse(indicatorFile!.Content);
        expect(parsed).toHaveLength(1);
        expect(parsed[0].fields).toEqual({
            Name: 'NF Customers',
            DeleteType: 'Soft',
            DeleteIndicatorFieldID: '@lookup:MJ: Entity Fields.Entity=NF Customers&Name=cst_delete_flag',
            DeleteIndicatorDeletedValue: '1',
            DeleteIndicatorLiveValue: '0',
        });
    });
});
