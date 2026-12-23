import { describe, it, expect } from 'vitest';
import { STANDARD_COLUMN_DESCRIPTIONS } from '../DDLGenerator.js';
import { SchemaEvolution } from '../SchemaEvolution.js';
import type {
    ExistingTableInfo,
    SchemaDiff,
    SourceObjectInfo,
    TargetColumnConfig,
    TargetTableConfig,
} from '../interfaces.js';

function MakeSourceObject(): SourceObjectInfo {
    return {
        ExternalName: 'contacts',
        ExternalLabel: 'Contacts',
        Fields: [],
        PrimaryKeyFields: [],
        Relationships: [],
    };
}

function MakeColumn(
    name: string,
    sqlType: string,
    isNullable: boolean = true
): TargetColumnConfig {
    return {
        SourceFieldName: name,
        TargetColumnName: name,
        TargetSqlType: sqlType,
        IsNullable: isNullable,
        MaxLength: null,
        Precision: null,
        Scale: null,
        DefaultValue: null,
    };
}

function MakeExistingTable(
    columns: Array<{ Name: string; SqlType: string; IsNullable: boolean }>,
    platform: 'sqlserver' | 'postgresql'
): ExistingTableInfo {
    const isSql = platform === 'sqlserver';
    const standard = Object.keys(STANDARD_COLUMN_DESCRIPTIONS).map(name => ({
        Name: name,
        SqlType: isSql ? 'NVARCHAR(50)' : 'VARCHAR(50)',
        IsNullable: true,
    }));
    return {
        SchemaName: 'hubspot',
        TableName: 'Contact',
        Columns: [...columns, ...standard].map(col => ({
            ...col,
            MaxLength: null,
            Precision: null,
            Scale: null,
        })),
    };
}

function MakeTargetConfig(columns: TargetColumnConfig[]): TargetTableConfig {
    return {
        SourceObjectName: 'contacts',
        SchemaName: 'hubspot',
        TableName: 'Contact',
        EntityName: 'HubSpot Contact',
        PrimaryKeyFields: [],
        Columns: columns,
        SoftForeignKeys: [],
    };
}

describe('SchemaEvolution — preserve existing integration column types (#6410)', () => {
    const evo = new SchemaEvolution();

    it('keeps DiffSchema add-only by default so existing column types and nullability are not altered without opt-in', () => {
        const target = MakeTargetConfig([
            MakeColumn('email', 'VARCHAR(500)', true),
            MakeColumn('status', 'VARCHAR(100)', false),
            MakeColumn('new_field', 'TEXT', true),
        ]);
        const existing = MakeExistingTable([
            { Name: 'email', SqlType: 'VARCHAR(100)', IsNullable: true },
            { Name: 'status', SqlType: 'VARCHAR(100)', IsNullable: true },
        ], 'postgresql');

        const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'postgresql');
        expect(diff.AddedColumns.map(c => c.TargetColumnName)).toEqual(['new_field']);
        expect(diff.ModifiedColumns).toEqual([]);
        expect(diff.Warnings.length).toBeGreaterThanOrEqual(2);

        const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'postgresql');
        expect(sql).toContain('ADD COLUMN IF NOT EXISTS "new_field"');
        expect(sql).not.toContain('ALTER COLUMN');
        expect(sql).not.toContain('DROP VIEW');
    });

    it('never proposes invalid inferred types such as datetimeoffset(4000), bit(4000), or decimal(4000,2) on SQL Server', () => {
        const target = MakeTargetConfig([
            MakeColumn('updated_at', 'datetimeoffset(4000)', true),
            MakeColumn('is_active', 'bit(4000)', true),
            MakeColumn('amount', 'decimal(4000,2)', true),
        ]);
        const existing = MakeExistingTable([
            { Name: 'updated_at', SqlType: 'DATETIME2', IsNullable: true },
            { Name: 'is_active', SqlType: 'BIT', IsNullable: false },
            { Name: 'amount', SqlType: 'DECIMAL(10,2)', IsNullable: true },
        ], 'sqlserver');

        const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
        expect(diff.ModifiedColumns).toEqual([]);
        expect(diff.Warnings).toHaveLength(3);
        expect(diff.Warnings.some(w => w.includes('datetimeoffset(4000)'))).toBe(true);
        expect(diff.Warnings.some(w => w.includes('bit(4000)'))).toBe(true);
        expect(diff.Warnings.some(w => w.includes('decimal(4000,2)'))).toBe(true);

        const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
        expect(sql).not.toContain('ALTER COLUMN');
        expect(sql).not.toContain('datetimeoffset(4000)');
        expect(sql).not.toContain('bit(4000)');
        expect(sql).not.toContain('decimal(4000,2)');
    });

    it('never emits ALTER COLUMN or drops views in GenerateEvolutionMigration for cross-family reverts or invalid platform types on PostgreSQL', () => {
        const diff: SchemaDiff = {
            AddedColumns: [],
            ModifiedColumns: [
                { ColumnName: 'record_id', OldType: 'uuid', NewType: 'TEXT', OldNullable: false, NewNullable: true },
                { ColumnName: 'created_at', OldType: 'timestamptz', NewType: 'TEXT', OldNullable: true, NewNullable: true },
                { ColumnName: 'amount', OldType: 'numeric(18,2)', NewType: 'TEXT', OldNullable: true, NewNullable: true },
                { ColumnName: 'is_active', OldType: 'boolean', NewType: 'bit(4000)', OldNullable: false, NewNullable: true },
                { ColumnName: 'synced_at', OldType: 'timestamptz', NewType: 'datetimeoffset(4000)', OldNullable: true, NewNullable: true },
            ],
            RemovedColumns: [],
            Warnings: [],
        };

        const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'postgresql');
        expect(sql).not.toContain('ALTER COLUMN');
        expect(sql).not.toContain('DROP VIEW');
        expect(sql).toContain('-- SKIPPED:');
        expect(sql).toContain('record_id');
        expect(sql).toContain('created_at');
        expect(sql).toContain('amount');
        expect(sql).toContain('is_active');
        expect(sql).toContain('synced_at');
    });

    it('preserves admin-converted PostgreSQL types when source re-infers text or invalid types', () => {
        const target = MakeTargetConfig([
            MakeColumn('record_id', 'TEXT', true),
            MakeColumn('created_at', 'TEXT', true),
            MakeColumn('amount', 'TEXT', true),
            MakeColumn('is_active', 'bit(4000)', true),
            MakeColumn('modified_at', 'datetimeoffset(4000)', true),
        ]);
        const existing = MakeExistingTable([
            { Name: 'record_id', SqlType: 'uuid', IsNullable: false },
            { Name: 'created_at', SqlType: 'timestamptz', IsNullable: true },
            { Name: 'amount', SqlType: 'numeric(18,2)', IsNullable: true },
            { Name: 'is_active', SqlType: 'boolean', IsNullable: false },
            { Name: 'modified_at', SqlType: 'timestamptz', IsNullable: true },
        ], 'postgresql');

        const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'postgresql');
        expect(diff.ModifiedColumns).toEqual([]);
        expect(diff.Warnings).toHaveLength(5);

        const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'postgresql');
        expect(sql).not.toContain('ALTER COLUMN');
        expect(sql).not.toContain('DROP VIEW');
    });
});
