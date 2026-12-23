import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FindUncollatedStringColumns, MigrationStringCollationCheck } from '@memberjunction/standards';
import { SQLServerCodeGenProvider } from '../../../CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenProvider.js';
import type { MaterializedColumnSpec } from '../../../CodeGenLib/src/Database/codeGenDatabaseProvider.js';

const EXPECTED_COLLATION = 'SQL_Latin1_General_CP1_CI_AS';

describe('SQL Server string collation enforcement (MJ#6111)', () => {
  const provider = new SQLServerCodeGenProvider();

  it('pins SQL_Latin1_General_CP1_CI_AS on string columns emitted by generateMaterializedTableSQL', () => {
    const columns: MaterializedColumnSpec[] = [
      { Name: 'id', SQLType: 'varchar(64)', Nullable: false, IsPrimaryKey: true },
      { Name: 'name', SQLType: 'nvarchar(255)', Nullable: false, IsPrimaryKey: false },
      { Name: 'code', SQLType: 'CHAR(2)', Nullable: true, IsPrimaryKey: false },
      { Name: 'flag', SQLType: 'nchar(1)', Nullable: true, IsPrimaryKey: false },
      { Name: 'hash_bin', SQLType: 'varchar(64) COLLATE Latin1_General_100_BIN2', Nullable: false, IsPrimaryKey: false },
      { Name: 'total_amount', SQLType: 'decimal(18,2)', Nullable: true, IsPrimaryKey: false },
    ];

    const sql = provider.generateMaterializedTableSQL('__mj', 'materialized_DemoSummary', columns);

    expect(sql).toContain(`[id] varchar(64) COLLATE ${EXPECTED_COLLATION} NOT NULL`);
    expect(sql).toContain(`[name] nvarchar(255) COLLATE ${EXPECTED_COLLATION} NOT NULL`);
    expect(sql).toContain(`[code] CHAR(2) COLLATE ${EXPECTED_COLLATION} NULL`);
    expect(sql).toContain(`[flag] nchar(1) COLLATE ${EXPECTED_COLLATION} NULL`);
    expect(sql).toContain('[hash_bin] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL');
    expect(sql).toContain('[total_amount] decimal(18,2) NULL');
    expect(sql).not.toContain(`decimal(18,2) COLLATE ${EXPECTED_COLLATION}`);

    // Note: hash_bin intentionally declares Latin1_General_100_BIN2; passing no expected collation
    // checks that every string column declares an explicit COLLATE clause.
    expect(FindUncollatedStringColumns(sql.split('\n'))).toEqual([]);
  });

  it('passes migration-string-collation with expected collation when all generated columns use default string types', () => {
    const columns: MaterializedColumnSpec[] = [
      { Name: 'id', SQLType: 'uniqueidentifier', Nullable: false, IsPrimaryKey: true },
      { Name: 'label', SQLType: 'nvarchar(100)', Nullable: false, IsPrimaryKey: false },
      { Name: 'notes', SQLType: 'NVARCHAR(MAX)', Nullable: true, IsPrimaryKey: false },
      { Name: 'slug', SQLType: '[varchar](64)', Nullable: false, IsPrimaryKey: false },
    ];

    const sql = provider.generateMaterializedTableSQL('__mj', 'materialized_Labels', columns);

    expect(FindUncollatedStringColumns(sql.split('\n'), EXPECTED_COLLATION)).toEqual([]);
  });

  it('pins SQL_Latin1_General_CP1_CI_AS on string columns emitted by addColumnSQL', () => {
    const addNvarchar = provider.addColumnSQL('__mj', 'Persona', 'Name', 'NVARCHAR(255)', false, "N''");
    const addVarchar = provider.addColumnSQL('__mj', 'Persona', 'Code', 'varchar(32) ', true);
    const addExplicit = provider.addColumnSQL('__mj', 'Persona', 'Fingerprint', 'VARCHAR(64) COLLATE Latin1_General_100_BIN2', false);
    const addDate = provider.addColumnSQL('__mj', 'Persona', '__mj_CreatedAt', 'DATETIMEOFFSET', false, 'GETUTCDATE()');

    expect(addNvarchar).toBe(
      `ALTER TABLE [__mj].[Persona] ADD [Name] NVARCHAR(255) COLLATE ${EXPECTED_COLLATION} NOT NULL DEFAULT N''`,
    );
    expect(addVarchar).toBe(
      `ALTER TABLE [__mj].[Persona] ADD [Code] varchar(32) COLLATE ${EXPECTED_COLLATION} NULL`,
    );
    expect(addExplicit).toBe(
      'ALTER TABLE [__mj].[Persona] ADD [Fingerprint] VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL',
    );
    expect(addDate).not.toContain('COLLATE');

    expect(FindUncollatedStringColumns([addNvarchar, addVarchar], EXPECTED_COLLATION)).toEqual([]);
  });

  it('pins SQL_Latin1_General_CP1_CI_AS on string columns emitted by alterColumnTypeAndNullabilitySQL', () => {
    const alterNvarchar = provider.alterColumnTypeAndNullabilitySQL('__mj', 'Persona', 'Name', 'NVARCHAR(255)', false);
    const alterExplicit = provider.alterColumnTypeAndNullabilitySQL(
      '__mj',
      'Persona',
      'Fingerprint',
      'VARCHAR(64) COLLATE Latin1_General_100_BIN2',
      true,
    );
    const alterGuid = provider.alterColumnTypeAndNullabilitySQL('__mj', 'Persona', 'UserID', 'UNIQUEIDENTIFIER', true);

    expect(alterNvarchar).toBe(
      `ALTER TABLE [__mj].[Persona] ALTER COLUMN [Name] NVARCHAR(255) COLLATE ${EXPECTED_COLLATION} NOT NULL`,
    );
    expect(alterExplicit).toBe(
      'ALTER TABLE [__mj].[Persona] ALTER COLUMN [Fingerprint] VARCHAR(64) COLLATE Latin1_General_100_BIN2 NULL',
    );
    expect(alterGuid).toBe('ALTER TABLE [__mj].[Persona] ALTER COLUMN [UserID] UNIQUEIDENTIFIER NULL');
  });

  describe('migration-string-collation standard integration', () => {
    let repo: string;

    beforeEach(() => {
      repo = mkdtempSync(join(tmpdir(), 'mj-cli-collation-'));
      mkdirSync(join(repo, 'migrations', 'v6'), { recursive: true });
    });

    afterEach(() => {
      rmSync(repo, { recursive: true, force: true });
    });

    it('flags uncollated columns and accepts CodeGen-emitted materialized table DDL in a new migration', async () => {
      const badMigration = join('migrations', 'v6', 'V202612220001__v6.3.x__Uncollated.sql');
      const goodMigration = join('migrations', 'v6', 'V202612220002__v6.3.x__Generated.sql');

      writeFileSync(join(repo, badMigration), 'CREATE TABLE [__mj].[Uncollated] ([Name] NVARCHAR(100) NOT NULL);\n');
      writeFileSync(
        join(repo, goodMigration),
        provider.generateMaterializedTableSQL('__mj', 'materialized_Items', [
          { Name: 'id', SQLType: 'varchar(64)', Nullable: false, IsPrimaryKey: true },
          { Name: 'title', SQLType: 'nvarchar(255)', Nullable: false, IsPrimaryKey: false },
        ]) + '\n',
      );

      const result = await MigrationStringCollationCheck.Run({
        RepoRoot: repo,
        Roots: ['migrations'],
        Options: { FromVersion: '202610221306', Collation: EXPECTED_COLLATION, Exempt: [] },
      });

      expect(result.Violations.map((v) => v.File)).toEqual([badMigration]);
      expect(result.Violations[0].Message).toContain(`COLLATE ${EXPECTED_COLLATION}`);
    });
  });
});
