import { describe, it, expect } from 'vitest';
import { STANDARD_COLUMN_DESCRIPTIONS } from '../DDLGenerator.js';
import { SchemaBuilder } from '../SchemaBuilder.js';
import { SchemaEvolution } from '../SchemaEvolution.js';
import type { SourceObjectInfo, TargetTableConfig, TargetColumnConfig, ExistingTableInfo } from '../interfaces.js';

function MakeSourceObject(fields: Array<{ Name: string; SourceType: string }> = []): SourceObjectInfo {
    return {
        ExternalName: 'contacts',
        ExternalLabel: 'Contacts',
        Fields: fields.map(f => ({
            Name: f.Name,
            Label: f.Name,
            SourceType: f.SourceType,
            IsRequired: false,
            MaxLength: null,
            Precision: null,
            Scale: null,
            DefaultValue: null,
            IsPrimaryKey: false,
            IsForeignKey: false,
            ForeignKeyTarget: null,
        })),
        PrimaryKeyFields: [],
        Relationships: [],
    };
}

function MakeTargetConfig(columns: TargetColumnConfig[]): TargetTableConfig {
    return {
        SourceObjectName: 'contacts',
        SchemaName: 'hubspot',
        TableName: 'Contact',
        EntityName: 'HubSpot Contact',
        Columns: columns,
        SoftForeignKeys: [],
    };
}

function MakeExistingTable(columns: Array<{ Name: string; SqlType: string; IsNullable: boolean }>): ExistingTableInfo {
    // Real mirror tables always carry the standard __mj_integration_* columns. Include them so
    // EnsureStandardColumns is a no-op for these source-diff tests; tests for the backfill behavior
    // pass an existing table that omits them on purpose.
    const standard = [
        { Name: '__mj_integration_InstanceCode', SqlType: 'NVARCHAR(50)', IsNullable: true },
        { Name: '__mj_integration_SyncStatus', SqlType: 'NVARCHAR(50)', IsNullable: false },
        { Name: '__mj_integration_LastSyncedAt', SqlType: 'DATETIMEOFFSET', IsNullable: true },
        { Name: '__mj_integration_LastSyncedSnapshot', SqlType: 'NVARCHAR(MAX)', IsNullable: true },
        { Name: '__mj_integration_SyncMessage', SqlType: 'NVARCHAR(MAX)', IsNullable: true },
        { Name: '__mj_integration_ContentHash', SqlType: 'NVARCHAR(64)', IsNullable: true },
        { Name: '__mj_integration_CustomOverflow', SqlType: 'NVARCHAR(MAX)', IsNullable: true },
        // Per-record sync ledger (plan §2.5)
        { Name: '__mj_integration_ExternalVersion', SqlType: 'NVARCHAR(255)', IsNullable: true },
        { Name: '__mj_integration_LastSeenModifiedValue', SqlType: 'NVARCHAR(255)', IsNullable: true },
        { Name: '__mj_integration_LastReconciledAt', SqlType: 'DATETIMEOFFSET', IsNullable: true },
        { Name: '__mj_integration_LastWriterDirection', SqlType: 'NVARCHAR(10)', IsNullable: true },
        { Name: '__mj_integration_IsTombstoned', SqlType: 'BIT', IsNullable: false },
        { Name: '__mj_integration_DeletedDetectedAt', SqlType: 'DATETIMEOFFSET', IsNullable: true },
    ];
    return {
        SchemaName: 'hubspot',
        TableName: 'Contact',
        Columns: [...columns, ...standard].map(c => ({ ...c, MaxLength: null, Precision: null, Scale: null })),
    };
}

/** Existing table that LACKS the new standard sync columns (e.g. created before they existed). */
function MakeLegacyExistingTable(columns: Array<{ Name: string; SqlType: string; IsNullable: boolean }>): ExistingTableInfo {
    return {
        SchemaName: 'hubspot',
        TableName: 'Contact',
        Columns: columns.map(c => ({ ...c, MaxLength: null, Precision: null, Scale: null })),
    };
}

describe('SchemaEvolution', () => {
    const evo = new SchemaEvolution();

    describe('DiffSchema', () => {
        it('should detect added columns', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
                { SourceFieldName: 'phone', TargetColumnName: 'Phone', TargetSqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.AddedColumns).toHaveLength(1);
            expect(diff.AddedColumns[0].TargetColumnName).toBe('Phone');
            expect(diff.ModifiedColumns).toHaveLength(0);
        });

        it('should detect modified columns (type change within same family)', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(500)', IsNullable: true, MaxLength: 500, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.ModifiedColumns).toHaveLength(1);
            expect(diff.ModifiedColumns[0].OldType).toBe('NVARCHAR(255)');
            expect(diff.ModifiedColumns[0].NewType).toBe('NVARCHAR(500)');
        });

        it('should warn and skip cross-family type changes on existing columns (e.g. NVARCHAR to INT or DECIMAL)', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'amount', TargetColumnName: 'Amount', TargetSqlType: 'DECIMAL(28,2)', IsNullable: true, MaxLength: null, Precision: 28, Scale: 2, DefaultValue: null },
                { SourceFieldName: 'count', TargetColumnName: 'Count', TargetSqlType: 'INT', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
                { SourceFieldName: 'created_at', TargetColumnName: 'CreatedAt', TargetSqlType: 'DATETIMEOFFSET', IsNullable: true, MaxLength: null, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'Amount', SqlType: 'NVARCHAR(255)', IsNullable: true },
                { Name: 'Count', SqlType: 'NVARCHAR(255)', IsNullable: true },
                { Name: 'CreatedAt', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.ModifiedColumns).toHaveLength(0);
            expect(diff.Warnings).toHaveLength(3);
            expect(diff.Warnings[0]).toContain("Column 'Amount' type family changed from NVARCHAR(255) to DECIMAL(28,2)");
            expect(diff.Warnings[1]).toContain("Column 'Count' type family changed from NVARCHAR(255) to INT");
            expect(diff.Warnings[2]).toContain("Column 'CreatedAt' type family changed from NVARCHAR(255) to DATETIMEOFFSET");
        });

        it('should detect modified columns (nullability change)', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(255)', IsNullable: false, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.ModifiedColumns).toHaveLength(1);
            expect(diff.ModifiedColumns[0].OldNullable).toBe(true);
            expect(diff.ModifiedColumns[0].NewNullable).toBe(false);
        });

        it('should detect removed columns', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
                { Name: 'Phone', SqlType: 'NVARCHAR(50)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.RemovedColumns).toHaveLength(1);
            expect(diff.RemovedColumns[0]).toBe('Phone');
        });

        it('should ignore standard integration columns', () => {
            const target = MakeTargetConfig([]);
            const existing = MakeExistingTable([
                { Name: 'ID', SqlType: 'UNIQUEIDENTIFIER', IsNullable: false },
                { Name: 'SourceRecordID', SqlType: 'NVARCHAR(255)', IsNullable: false },
                { Name: '__mj_CreatedAt', SqlType: 'DATETIMEOFFSET', IsNullable: false },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.RemovedColumns).toHaveLength(0);
            expect(diff.AddedColumns).toHaveLength(0);
        });

        it('should be case-insensitive on column name matching', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            ]);
            const existing = MakeExistingTable([
                { Name: 'email', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.AddedColumns).toHaveLength(0);
        });

        it('should ALTER-add missing standard __mj_integration_* columns to a legacy table', () => {
            const target = MakeTargetConfig([
                { SourceFieldName: 'email', TargetColumnName: 'Email', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
            ]);
            // Legacy table has only SyncStatus + LastSyncedAt — missing the snapshot + message cols.
            const existing = MakeLegacyExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
                { Name: '__mj_integration_SyncStatus', SqlType: 'NVARCHAR(50)', IsNullable: false },
                { Name: '__mj_integration_LastSyncedAt', SqlType: 'DATETIMEOFFSET', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            const added = diff.AddedColumns.map(c => c.TargetColumnName);
            expect(added).toContain('__mj_integration_LastSyncedSnapshot');
            expect(added).toContain('__mj_integration_SyncMessage');
            // Already-present standard columns are NOT re-added.
            expect(added).not.toContain('__mj_integration_SyncStatus');
            expect(added).not.toContain('__mj_integration_LastSyncedAt');

            // Backfilled standard columns carry STANDARD_COLUMN_DESCRIPTIONS end-to-end into DDL.
            const snapshotCol = diff.AddedColumns.find(c => c.TargetColumnName === '__mj_integration_LastSyncedSnapshot');
            expect(snapshotCol?.Description).toBe(STANDARD_COLUMN_DESCRIPTIONS['__mj_integration_LastSyncedSnapshot']);
            const ssSql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
            expect(ssSql).toContain('sp_addextendedproperty');
            expect(ssSql).toContain("@level2name = N'__mj_integration_LastSyncedSnapshot'");

            const pgDiff = evo.DiffSchema(MakeSourceObject(), target, existing, 'postgresql');
            const pgSql = evo.GenerateEvolutionMigration(pgDiff, 'hubspot', 'Contact', 'postgresql');
            expect(pgSql).toContain(`COMMENT ON COLUMN "hubspot"."Contact"."__mj_integration_LastSyncedSnapshot" IS`);

            // A legacy table with zero standard columns backfills all 12 with non-empty descriptions.
            const bareExisting = MakeLegacyExistingTable([
                { Name: 'Email', SqlType: 'NVARCHAR(255)', IsNullable: true },
            ]);
            const fullBackfill = evo.DiffSchema(MakeSourceObject(), target, bareExisting, 'sqlserver');
            const backfilledStd = fullBackfill.AddedColumns.filter(c => c.TargetColumnName.startsWith('__mj_integration_'));
            expect(new Set(backfilledStd.map(c => c.TargetColumnName))).toEqual(new Set(Object.keys(STANDARD_COLUMN_DESCRIPTIONS)));
            for (const col of backfilledStd) {
                expect(col.Description?.trim().length).toBeGreaterThan(0);
            }
        });

        it('should add a key column that the existing table does not have, as nullable', () => {
            // The key gained a parent column: `list_id` → `list_id + newsletter_id`.
            const target: TargetTableConfig = {
                ...MakeTargetConfig([
                    { SourceFieldName: 'list_id', TargetColumnName: 'list_id', TargetSqlType: 'NVARCHAR(100)', IsNullable: false, MaxLength: 100, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'newsletter_id', TargetColumnName: 'newsletter_id', TargetSqlType: 'NVARCHAR(100)', IsNullable: false, MaxLength: 100, Precision: null, Scale: null, DefaultValue: null },
                ]),
                PrimaryKeyFields: ['list_id', 'newsletter_id'],
            };
            const existing = MakeExistingTable([
                { Name: 'list_id', SqlType: 'NVARCHAR(100)', IsNullable: false },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.AddedColumns.map(c => c.TargetColumnName)).toEqual(['newsletter_id']);
            // Rows already in the table have no value for it, so it cannot be NOT NULL.
            expect(diff.AddedColumns[0].IsNullable).toBe(true);
        });

        it('should warn that rows stored before an added key column must be cleared and fully re-synced', () => {
            // Stored rows have NULL in the new key column, so a sync cannot match them to incoming records.
            const target: TargetTableConfig = {
                ...MakeTargetConfig([
                    { SourceFieldName: 'list_id', TargetColumnName: 'list_id', TargetSqlType: 'NVARCHAR(100)', IsNullable: false, MaxLength: 100, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'newsletter_id', TargetColumnName: 'newsletter_id', TargetSqlType: 'NVARCHAR(100)', IsNullable: false, MaxLength: 100, Precision: null, Scale: null, DefaultValue: null },
                ]),
                PrimaryKeyFields: ['list_id', 'newsletter_id'],
            };
            const existing = MakeExistingTable([
                { Name: 'list_id', SqlType: 'NVARCHAR(100)', IsNullable: false },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.Warnings).toHaveLength(1);
            expect(diff.Warnings[0]).toContain("'newsletter_id'");
            expect(diff.Warnings[0]).toContain('hubspot.Contact');
            expect(diff.Warnings[0]).toMatch(/clear .*record maps.*full sync/i);
        });

        it('should not warn about a key column that differs only in nullability', () => {
            // The state a key column is left in once it was added as nullable.
            const target: TargetTableConfig = {
                ...MakeTargetConfig([
                    { SourceFieldName: 'newsletter_id', TargetColumnName: 'newsletter_id', TargetSqlType: 'NVARCHAR(100)', IsNullable: false, MaxLength: 100, Precision: null, Scale: null, DefaultValue: null },
                ]),
                PrimaryKeyFields: ['newsletter_id'],
            };
            const existing = MakeExistingTable([
                { Name: 'newsletter_id', SqlType: 'NVARCHAR(100)', IsNullable: true },
            ]);

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.Warnings).toEqual([]);
            expect(diff.AddedColumns).toHaveLength(0);
            expect(diff.ModifiedColumns).toHaveLength(0);
        });
    });

    describe('GenerateEvolutionMigration', () => {
        it('should produce ALTER TABLE ADD for new columns', () => {
            const diff = {
                AddedColumns: [
                    { SourceFieldName: 'phone', TargetColumnName: 'Phone', TargetSqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null, DefaultValue: null },
                ],
                ModifiedColumns: [],
                RemovedColumns: [],
            };
            const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
            expect(sql).toContain('ALTER TABLE [hubspot].[Contact]');
            expect(sql).toContain('ADD [Phone]');
        });

        it('should emit column descriptions on added columns for SQL Server and PostgreSQL', () => {
            const diff = {
                AddedColumns: [
                    { SourceFieldName: 'phone', TargetColumnName: 'Phone', TargetSqlType: 'NVARCHAR(50)', IsNullable: true, MaxLength: 50, Precision: null, Scale: null, DefaultValue: null, Description: 'Primary business phone number' },
                ],
                ModifiedColumns: [],
                RemovedColumns: [],
            };
            const ssSql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
            expect(ssSql).toContain('sp_addextendedproperty');
            expect(ssSql).toContain("@value = N'Primary business phone number'");
            expect(ssSql).toContain("@level2name = N'Phone'");

            const pgDiff = {
                ...diff,
                AddedColumns: [{ ...diff.AddedColumns[0], TargetSqlType: 'VARCHAR(50)' }],
            };
            const pgSql = evo.GenerateEvolutionMigration(pgDiff, 'hubspot', 'Contact', 'postgresql');
            expect(pgSql).toContain(`COMMENT ON COLUMN "hubspot"."Contact"."Phone" IS 'Primary business phone number';`);
        });

        it('should produce ALTER TABLE ALTER for modified columns', () => {
            const diff = {
                AddedColumns: [],
                ModifiedColumns: [{
                    ColumnName: 'Email',
                    OldType: 'NVARCHAR(100)',
                    NewType: 'NVARCHAR(255)',
                    OldNullable: true,
                    NewNullable: true,
                }],
                RemovedColumns: [],
            };
            const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
            expect(sql).toContain('ALTER COLUMN [Email] NVARCHAR(255)');
        });

        it('should produce DEPRECATED comment for removed columns', () => {
            const diff = {
                AddedColumns: [],
                ModifiedColumns: [],
                RemovedColumns: ['OldField'],
                Warnings: [],
            };
            const sql = evo.GenerateEvolutionMigration(diff, 'hubspot', 'Contact', 'sqlserver');
            expect(sql).toContain('DEPRECATED');
            expect(sql).toContain('OldField');
        });

        it('should drop dependent SQL Server indexes before ALTER COLUMN with unique batch variables', () => {
            const diff = {
                AddedColumns: [],
                ModifiedColumns: [
                    {
                        ColumnName: 'versionnumber',
                        OldType: 'NVARCHAR(450)',
                        NewType: 'NVARCHAR(MAX)',
                        OldNullable: false,
                        NewNullable: true,
                    },
                    {
                        ColumnName: 'address1_addressid',
                        OldType: 'NVARCHAR(450)',
                        NewType: 'NVARCHAR(812)',
                        OldNullable: false,
                        NewNullable: true,
                    },
                ],
                RemovedColumns: [],
                Warnings: [],
            };
            const sql = evo.GenerateEvolutionMigration(diff, 'protech', 'account', 'sqlserver');

            // Each ALTER COLUMN must be preceded by a dynamic drop of dependent non-PK indexes
            const firstDropIdx = sql.indexOf("LOWER(c.name) = LOWER(N'versionnumber')");
            const firstAlterIdx = sql.indexOf('ALTER COLUMN [versionnumber] NVARCHAR(MAX) NULL');
            expect(firstDropIdx).toBeGreaterThan(-1);
            expect(firstAlterIdx).toBeGreaterThan(firstDropIdx);

            const secondDropIdx = sql.indexOf("LOWER(c.name) = LOWER(N'address1_addressid')");
            const secondAlterIdx = sql.indexOf('ALTER COLUMN [address1_addressid] NVARCHAR(812) NULL');
            expect(secondDropIdx).toBeGreaterThan(firstAlterIdx);
            expect(secondAlterIdx).toBeGreaterThan(secondDropIdx);

            // Unique T-SQL variable names scoped by table+column so multi-table batches never collide
            expect(sql).toContain('DECLARE @dropIdx_account_versionnumber NVARCHAR(MAX)');
            expect(sql).toContain('DECLARE @dropIdx_account_address1_addressid NVARCHAR(MAX)');

            const contactSql = evo.GenerateEvolutionMigration({
                AddedColumns: [],
                ModifiedColumns: [
                    {
                        ColumnName: 'versionnumber',
                        OldType: 'NVARCHAR(450)',
                        NewType: 'NVARCHAR(MAX)',
                        OldNullable: false,
                        NewNullable: true,
                    },
                ],
                RemovedColumns: [],
                Warnings: [],
            }, 'protech', 'contact', 'sqlserver');
            expect(contactSql).toContain('DECLARE @dropIdx_contact_versionnumber NVARCHAR(MAX)');
        });

        it('should drop and recreate soft-PK indexes when a table is re-keyed even with no column changes', () => {
            const target: TargetTableConfig = {
                ...MakeTargetConfig([
                    { SourceFieldName: 'pa_chapterid', TargetColumnName: 'pa_chapterid', TargetSqlType: 'NVARCHAR(450)', IsNullable: false, MaxLength: 450, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'pa_name', TargetColumnName: 'pa_name', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
                ]),
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                PrimaryKeyFields: ['pa_chapterid'],
            };
            const existing: ExistingTableInfo = {
                ...MakeExistingTable([
                    { Name: 'pa_chapterid', SqlType: 'NVARCHAR(450)', IsNullable: true },
                    { Name: 'pa_name', SqlType: 'NVARCHAR(255)', IsNullable: true },
                ]),
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                PrimaryKeyFields: ['pa_name'],
            };

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.DroppedIndexes).toEqual(expect.arrayContaining([
                'IX_protech_pa_chapter_PK',
                'IDX_AUTO_MJ_SOFTPK_pa_chapter',
            ]));
            expect(diff.AddedIndexes).toEqual(expect.arrayContaining([
                { IndexName: 'IX_protech_pa_chapter_PK', Columns: ['pa_chapterid'] },
            ]));

            const ssSql = evo.GenerateEvolutionMigration(diff, 'protech', 'pa_chapter', 'sqlserver');
            const dropPkPos = ssSql.indexOf('IX_protech_pa_chapter_PK');
            const dropSoftPkPos = ssSql.indexOf('IDX_AUTO_MJ_SOFTPK_pa_chapter');
            const createPkPos = ssSql.indexOf('CREATE INDEX [IX_protech_pa_chapter_PK]');
            expect(dropPkPos).toBeGreaterThan(-1);
            expect(dropSoftPkPos).toBeGreaterThan(-1);
            expect(createPkPos).toBeGreaterThan(dropPkPos);
            expect(ssSql).toContain('([pa_chapterid])');

            // PostgreSQL should emit PG DROP INDEX IF EXISTS, not T-SQL sys.indexes
            const pgSql = evo.GenerateEvolutionMigration(diff, 'protech', 'pa_chapter', 'postgresql');
            expect(pgSql).not.toContain('sys.indexes');
            expect(pgSql).toContain('DROP INDEX IF EXISTS "protech"."IX_protech_pa_chapter_PK"');
            expect(pgSql).toContain('DROP INDEX IF EXISTS "protech"."IDX_AUTO_MJ_SOFTPK_pa_chapter"');
        });

        it('does not treat reordered __mj_integration_InstanceCode composite PK as a re-key', () => {
            const target: TargetTableConfig = {
                ...MakeTargetConfig([
                    { SourceFieldName: 'pa_chapterid', TargetColumnName: 'pa_chapterid', TargetSqlType: 'NVARCHAR(450)', IsNullable: false, MaxLength: 450, Precision: null, Scale: null, DefaultValue: null },
                ]),
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                PrimaryKeyFields: ['pa_chapterid', '__mj_integration_InstanceCode'],
            };
            const existing: ExistingTableInfo = {
                ...MakeExistingTable([
                    { Name: 'pa_chapterid', SqlType: 'NVARCHAR(450)', IsNullable: false },
                ]),
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                PrimaryKeyFields: ['__mj_integration_InstanceCode', 'pa_chapterid'],
                Indexes: ['IX_protech_pa_chapter_PK'],
            };

            const diff = evo.DiffSchema(MakeSourceObject(), target, existing, 'sqlserver');
            expect(diff.DroppedIndexes).toBeUndefined();
            expect(diff.AddedIndexes).toEqual([]);
        });
    });

    describe('GenerateEvolutionSoftFKUpdates', () => {
        it('should return soft FKs for newly added FK columns', () => {
            const diff = {
                AddedColumns: [
                    { SourceFieldName: 'owner_id', TargetColumnName: 'OwnerID', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
                ],
                ModifiedColumns: [],
                RemovedColumns: [],
            };
            const config = MakeTargetConfig([]);
            config.SoftForeignKeys = [{
                SchemaName: 'hubspot', TableName: 'Contact', FieldName: 'OwnerID',
                TargetSchemaName: '__mj', TargetTableName: 'User', TargetFieldName: 'ID',
            }];

            const fks = evo.GenerateEvolutionSoftFKUpdates(diff, config);
            expect(fks).toHaveLength(1);
            expect(fks[0].FieldName).toBe('OwnerID');
        });
    });

    describe('SchemaBuilder re-key migration emission', () => {
        it('emits a migration and updated additionalSchemaInfo when only the soft PK changes on an existing table', () => {
            const builder = new SchemaBuilder();
            const sourceObj: SourceObjectInfo = {
                ExternalName: 'pa_chapter',
                ExternalLabel: 'Chapter',
                Fields: [
                    { Name: 'pa_chapterid', Label: 'Chapter ID', SourceType: 'string', IsRequired: true, MaxLength: 450, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: true, IsForeignKey: false, ForeignKeyTarget: null },
                    { Name: 'pa_name', Label: 'Name', SourceType: 'string', IsRequired: false, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null, IsPrimaryKey: false, IsForeignKey: false, ForeignKeyTarget: null },
                ],
                PrimaryKeyFields: ['pa_chapterid'],
                Relationships: [],
            };
            const target: TargetTableConfig = {
                SourceObjectName: 'pa_chapter',
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                EntityName: 'Protech Chapters',
                PrimaryKeyFields: ['pa_chapterid'],
                Columns: [
                    { SourceFieldName: 'pa_chapterid', TargetColumnName: 'pa_chapterid', TargetSqlType: 'NVARCHAR(450)', IsNullable: false, MaxLength: 450, Precision: null, Scale: null, DefaultValue: null },
                    { SourceFieldName: 'pa_name', TargetColumnName: 'pa_name', TargetSqlType: 'NVARCHAR(255)', IsNullable: true, MaxLength: 255, Precision: null, Scale: null, DefaultValue: null },
                ],
                SoftForeignKeys: [],
            };
            const existing: ExistingTableInfo = {
                ...MakeExistingTable([
                    { Name: 'pa_chapterid', SqlType: 'NVARCHAR(450)', IsNullable: true },
                    { Name: 'pa_name', SqlType: 'NVARCHAR(255)', IsNullable: true },
                ]),
                SchemaName: 'protech',
                TableName: 'pa_chapter',
                PrimaryKeyFields: ['pa_name'],
            };

            const out = builder.BuildSchema({
                SourceSchema: { Objects: [sourceObj] },
                TargetConfigs: [target],
                Platform: 'sqlserver',
                MJVersion: '6.2.2',
                SourceType: 'Protech',
                AdditionalSchemaInfoPath: '/tmp/nonexistent-additionalSchemaInfo.json',
                MigrationsDir: 'migrations/rsu',
                MetadataDir: 'metadata',
                ExistingTables: [existing],
                EntitySettingsForTargets: {},
            });

            expect(out.Errors).toEqual([]);
            expect(out.MigrationFiles).toHaveLength(1);
            expect(out.MigrationFiles[0].Content).toContain('IX_protech_pa_chapter_PK');
            expect(out.MigrationFiles[0].Content).toContain('IDX_AUTO_MJ_SOFTPK_pa_chapter');
            expect(out.MigrationFiles[0].Content).toContain('([pa_chapterid])');
            expect(out.AdditionalSchemaInfoUpdate?.Content).toContain('"FieldName": "pa_chapterid"');
        });
    });
});
