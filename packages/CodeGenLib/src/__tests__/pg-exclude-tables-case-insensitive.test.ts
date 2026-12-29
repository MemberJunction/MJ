import { describe, expect, it, vi } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import type { SQLDialect } from '@memberjunction/sql-dialect';

vi.mock('mssql', () => ({}));
vi.mock('../Misc/status_logging', () => ({
  logError: vi.fn(),
  LogMessage: vi.fn(),
  logStatus: vi.fn(),
  LogWarning: vi.fn(),
  StartSpinner: vi.fn(),
  UpdateSpinner: vi.fn(),
  SucceedSpinner: vi.fn(),
}));
vi.mock('../Database/sql', () => ({ SQLUtilityBase: class {} }));
vi.mock('../Misc/advanced_generation', () => ({ AdvancedGeneration: class {} }));
vi.mock('../Misc/sql_logging', () => ({ SQLLogging: { LogSQLAndExecute: vi.fn(async () => undefined) } }));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));

import { DEFAULT_CODEGEN_CONFIG, configInfo } from '../Config/config';
import { IsSchemaExcludedByConfig, IsTableExcludedByConfig } from '../Database/exclude-tables';
import { ManageMetadataBase } from '../Database/manage-metadata';

class TestableFilterMetadata extends ManageMetadataBase {
  constructor(private readonly _testDialect: SQLDialect) {
    super();
  }
  protected override get dialect(): SQLDialect {
    return this._testDialect;
  }
  public BuildFilter(prefix: string): string {
    return this.createExcludeTablesAndSchemasFilter(prefix);
  }
}

describe('PG-BUG-04: case-insensitive excludeTables filter and SystemEvent exclusion on PostgreSQL', () => {
  it('excludes SystemEvent in DEFAULT_CODEGEN_CONFIG.excludeTables', () => {
    const hasExplicitSystemEvent = DEFAULT_CODEGEN_CONFIG.excludeTables?.some(
      (entry) => typeof entry !== 'string' && entry.table.toLowerCase() === 'systemevent',
    );
    expect(hasExplicitSystemEvent).toBe(true);
    expect(IsTableExcludedByConfig('__mj', 'SystemEvent', DEFAULT_CODEGEN_CONFIG.excludeTables)).toBe(true);
  });

  it('emits case-insensitive table and schema exclusion predicates on PostgreSQL so sys% matches SystemEvent', () => {
    const origTables = configInfo.excludeTables;
    const origSchemas = configInfo.excludeSchemas;
    try {
      configInfo.excludeTables = [
        { schema: '%', table: 'sys%' },
        { schema: '%', table: 'SystemEvent' },
        { schema: '%', table: 'UserEffectivePrincipal' },
      ];
      configInfo.excludeSchemas = ['sys', 'staging'];

      const pgFilter = new TestableFilterMetadata(new PostgreSQLDialect()).BuildFilter('t.');
      // PG LIKE is case-sensitive; filter must use ILIKE or LOWER(...) so 'SystemEvent' matches 'sys%' and 'SystemEvent'
      expect(pgFilter).toMatch(/ILIKE|LOWER\(t\."TableName"\)/i);
      expect(pgFilter).not.toMatch(/t\."TableName"\s+LIKE\s+'sys%'/);
      expect(pgFilter).toContain('SystemEvent');

      // SQL Server keeps standard LIKE/= predicates
      const ssFilter = new TestableFilterMetadata(new SQLServerDialect()).BuildFilter('t.');
      expect(ssFilter).toContain("t.[TableName] LIKE 'sys%' ESCAPE '\\'");
      expect(ssFilter).toContain("t.[TableName] = 'SystemEvent'");

      // Astra M6: literal `_` and SQL Server `[` must be escaped so `tmp_%` does NOT match `TMPX`
      configInfo.excludeTables = [{ schema: '%', table: 'tmp_%' }, { schema: '%', table: 'log_[a]%' }];
      const pgEscaped = new TestableFilterMetadata(new PostgreSQLDialect()).BuildFilter('t.');
      expect(pgEscaped).toContain("t.\"TableName\" ILIKE 'tmp\\_%' ESCAPE '\\'");
      const ssEscaped = new TestableFilterMetadata(new SQLServerDialect()).BuildFilter('t.');
      expect(ssEscaped).toContain("t.[TableName] LIKE 'tmp\\_%' ESCAPE '\\'");
      expect(ssEscaped).toContain("t.[TableName] LIKE 'log\\_\\[a]%' ESCAPE '\\'");

      // Low #17: T-SQL bracket-escaped literal characters `[_]`, `[%]`, `[[]` must match literal `_`, `%`, `[`
      configInfo.excludeTables = [
        { schema: '%', table: '[_]%' },
        { schema: '%', table: '%[%]%' },
        { schema: '%', table: '[[]%' },
      ];
      const pgBracket = new TestableFilterMetadata(new PostgreSQLDialect()).BuildFilter('t.');
      expect(pgBracket).toContain("t.\"TableName\" ILIKE '\\_%' ESCAPE '\\'");
      expect(pgBracket).toContain("t.\"TableName\" ILIKE '%\\%%' ESCAPE '\\'");
      expect(pgBracket).toContain("t.\"TableName\" ILIKE '[%' ESCAPE '\\'");

      const ssBracket = new TestableFilterMetadata(new SQLServerDialect()).BuildFilter('t.');
      expect(ssBracket).toContain("t.[TableName] LIKE '\\_%' ESCAPE '\\'");
      expect(ssBracket).toContain("t.[TableName] LIKE '%\\%%' ESCAPE '\\'");
      expect(ssBracket).toContain("t.[TableName] LIKE '\\[%' ESCAPE '\\'");

      expect(IsTableExcludedByConfig('dbo', '_temp', [{ schema: '%', table: '[_]%' }])).toBe(true);
      expect(IsTableExcludedByConfig('dbo', 'temp', [{ schema: '%', table: '[_]%' }])).toBe(false);
      expect(IsTableExcludedByConfig('dbo', '[_]temp', [{ schema: '%', table: '[_]%' }])).toBe(false);
      expect(IsTableExcludedByConfig('dbo', '100%off', [{ schema: '%', table: '%[%]%' }])).toBe(true);
      expect(IsTableExcludedByConfig('dbo', '100off', [{ schema: '%', table: '%[%]%' }])).toBe(false);
      expect(IsTableExcludedByConfig('dbo', '[draft]', [{ schema: '%', table: '[[]%' }])).toBe(true);
      expect(IsTableExcludedByConfig('dbo', 'draft', [{ schema: '%', table: '[[]%' }])).toBe(false);
      expect(IsSchemaExcludedByConfig('_internal', ['[_]%'])).toBe(true);
      expect(IsSchemaExcludedByConfig('internal', ['[_]%'])).toBe(false);
    } finally {
      configInfo.excludeTables = origTables;
      configInfo.excludeSchemas = origSchemas;
    }
  });
});
