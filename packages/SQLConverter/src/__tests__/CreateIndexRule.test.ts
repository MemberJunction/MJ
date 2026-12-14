import { describe, it, expect } from 'vitest';
import { CreateIndexRule } from '../rules/CreateIndexRule.js';
import { CreateConversionContext } from '../rules/types.js';

const rule = new CreateIndexRule();
const context = CreateConversionContext('tsql', 'postgres');

function convert(sql: string): string {
  return rule.PostProcess!(sql, sql, context);
}

describe('CreateIndexRule', () => {
  describe('metadata', () => {
    it('should have the correct name, priority, and applies-to types', () => {
      expect(rule.Name).toBe('CreateIndexRule');
      expect(rule.Priority).toBe(70);
      expect(rule.AppliesTo).toEqual(['CREATE_INDEX', 'DROP_INDEX']);
      expect(rule.BypassSqlglot).toBe(true);
    });
  });

  describe('basic index creation', () => {
    it('should convert a simple CREATE INDEX', () => {
      const sql = 'CREATE INDEX [IX_Users_Email] ON [__mj].[Users] ([Email])';
      const result = convert(sql);
      expect(result).toContain('CREATE INDEX');
      expect(result).toContain('"IX_Users_Email"');
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('"Email"');
      expect(result).not.toContain('[');
      expect(result).not.toContain(']');
    });

    it('should handle multiple columns in index', () => {
      const sql = 'CREATE INDEX [IX_Foo_AB] ON [__mj].[Foo] ([ColA], [ColB])';
      const result = convert(sql);
      expect(result).toContain('"ColA"');
      expect(result).toContain('"ColB"');
    });

    // Regression: V202611110216 — an unbracketed column carrying a sort direction was left unquoted
    // (`StartedAt DESC`), PG folded it to `startedat`, and the CREATE INDEX failed at apply time.
    it('quotes an unbracketed column that carries a sort direction and preserves INCLUDE', () => {
      const sql = 'CREATE NONCLUSTERED INDEX IX_Run_CI_StartedAt\n    ON __mj.CompanyIntegrationRun (CompanyIntegrationID, StartedAt DESC)\n    INCLUDE (EndedAt)';
      const result = convert(sql);
      expect(result).toContain('("CompanyIntegrationID", "StartedAt" DESC)');
      expect(result).toContain('INCLUDE ("EndedAt")');
      expect(result).not.toMatch(/[(,]\s*StartedAt\b/);
    });

    it('quotes columns with ASC and NULLS FIRST/LAST modifiers', () => {
      const result = convert('CREATE INDEX IX_T ON __mj.T (ColA ASC, ColB DESC NULLS LAST, ColC NULLS FIRST)');
      expect(result).toContain('("ColA" ASC, "ColB" DESC NULLS LAST, "ColC" NULLS FIRST)');
    });

    it('leaves already-quoted and lowercase columns alone', () => {
      const result = convert('CREATE INDEX IX_T ON __mj.T ("ColA" DESC, lower_col)');
      expect(result).toContain('("ColA" DESC, lower_col)');
    });
  });

  describe('UNIQUE index', () => {
    it('should preserve UNIQUE keyword', () => {
      const sql = 'CREATE UNIQUE INDEX [UX_Users_Email] ON [__mj].[Users] ([Email])';
      const result = convert(sql);
      expect(result).toContain('CREATE UNIQUE INDEX');
      expect(result).toContain('"UX_Users_Email"');
    });
  });

  describe('CLUSTERED/NONCLUSTERED removal', () => {
    it('should remove CLUSTERED keyword', () => {
      const sql = 'CREATE CLUSTERED INDEX [IX_Foo_ID] ON [__mj].[Foo] ([ID])';
      const result = convert(sql);
      expect(result).not.toMatch(/\bCLUSTERED\b/i);
      expect(result).toContain('CREATE');
      expect(result).toContain('INDEX');
    });

    it('should remove NONCLUSTERED keyword', () => {
      const sql = 'CREATE NONCLUSTERED INDEX [IX_Foo_Name] ON [__mj].[Foo] ([Name])';
      const result = convert(sql);
      expect(result).not.toMatch(/\bNONCLUSTERED\b/i);
      expect(result).toContain('CREATE');
      expect(result).toContain('INDEX');
    });

    it('should remove UNIQUE NONCLUSTERED combination', () => {
      const sql = 'CREATE UNIQUE NONCLUSTERED INDEX [UX_Foo_Code] ON [__mj].[Foo] ([Code])';
      const result = convert(sql);
      expect(result).not.toMatch(/\bNONCLUSTERED\b/i);
      expect(result).toContain('CREATE UNIQUE');
      expect(result).toContain('INDEX');
    });
  });

  describe('WITH option block removal', () => {
    it('should remove WITH (PAD_INDEX = OFF, ...) option blocks', () => {
      const sql = 'CREATE INDEX [IX_Foo_Col] ON [__mj].[Foo] ([Col]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF)';
      const result = convert(sql);
      expect(result).not.toContain('WITH');
      expect(result).not.toContain('PAD_INDEX');
      expect(result).not.toContain('STATISTICS_NORECOMPUTE');
    });

    it('should remove WITH (FILLFACTOR = 80) blocks', () => {
      const sql = 'CREATE INDEX [IX_Bar_Col] ON [__mj].[Bar] ([Col]) WITH (FILLFACTOR = 80)';
      const result = convert(sql);
      expect(result).not.toContain('WITH');
      expect(result).not.toContain('FILLFACTOR');
    });
  });

  describe('ON filegroup removal', () => {
    it('should remove ON [PRIMARY] filegroup reference', () => {
      const sql = 'CREATE INDEX [IX_Foo_Col] ON [__mj].[Foo] ([Col]) ON [PRIMARY]';
      const result = convert(sql);
      expect(result).not.toContain('PRIMARY');
    });
  });

  describe('INCLUDE column preservation', () => {
    it('should preserve and quote INCLUDE (columns) clause', () => {
      const sql = 'CREATE INDEX [IX_Foo_Col] ON [__mj].[Foo] ([Col]) INCLUDE ([IncludedCol1], IncludedCol2)';
      const result = convert(sql);
      expect(result).toContain('INCLUDE ("IncludedCol1", "IncludedCol2")');
    });
  });

  describe('boolean value fixes', () => {
    it('should convert =(1) to =TRUE in WHERE clauses', () => {
      const sql = 'CREATE INDEX [IX_Foo_Active] ON [__mj].[Foo] ([Name]) WHERE [IsActive]=(1)';
      const result = convert(sql);
      expect(result).toContain('=TRUE');
      expect(result).not.toContain('=(1)');
    });

    it('should convert =(0) to =FALSE in WHERE clauses', () => {
      const sql = 'CREATE INDEX [IX_Foo_Inactive] ON [__mj].[Foo] ([Name]) WHERE [IsDeleted]=(0)';
      const result = convert(sql);
      expect(result).toContain('=FALSE');
      expect(result).not.toContain('=(0)');
    });
  });

  describe('filtered/partial indexes', () => {
    it('should preserve WHERE clause for partial indexes', () => {
      const sql = 'CREATE INDEX [IX_Foo_Active] ON [__mj].[Foo] ([Email]) WHERE [IsActive]=(1)';
      const result = convert(sql);
      expect(result).toContain('WHERE');
      expect(result).toContain('"IsActive"=TRUE');
    });
  });

  describe('output formatting', () => {
    it('should ensure output ends with semicolon and newline', () => {
      const sql = 'CREATE INDEX [IX_Foo_Col] ON [__mj].[Foo] ([Col])';
      const result = convert(sql);
      expect(result).toMatch(/;\n$/);
    });

    it('should not double semicolons if already present', () => {
      const sql = 'CREATE INDEX [IX_Foo_Col] ON [__mj].[Foo] ([Col]);';
      const result = convert(sql);
      expect(result).not.toContain(';;');
      expect(result).toMatch(/;\n$/);
    });
  });

  describe('combined options', () => {
    it('should handle index with NONCLUSTERED, WITH, INCLUDE, and ON together', () => {
      const sql = `CREATE NONCLUSTERED INDEX [IX_Complex] ON [__mj].[BigTable] ([ColA], [ColB])
INCLUDE ([ColC], [ColD])
WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF)
ON [PRIMARY]`;
      const result = convert(sql);
      expect(result).not.toMatch(/\bNONCLUSTERED\b/i);
      expect(result).toContain('INCLUDE ("ColC", "ColD")');
      expect(result).not.toContain('PAD_INDEX');
      expect(result).not.toContain('PRIMARY');
      expect(result).toContain('"IX_Complex"');
      expect(result).toContain('__mj."BigTable"');
      expect(result).toContain('"ColA"');
      expect(result).toContain('"ColB"');
    });
  });
});

// Issue #5955: T-SQL `DROP INDEX name ON table` is not PostgreSQL.
describe('CreateIndexRule — DROP INDEX (issue #5955)', () => {
  it('rewrites DROP INDEX name ON schema.table to a schema-qualified DROP INDEX IF EXISTS', () => {
    expect(convert('DROP INDEX [UQ_FeatureValueCache_Key] ON [__mj].[FeatureValueCache];').trim())
      .toBe('DROP INDEX IF EXISTS __mj."UQ_FeatureValueCache_Key";');
  });

  it('accepts DROP INDEX IF EXISTS and an unqualified table', () => {
    expect(convert('DROP INDEX IF EXISTS IX_Foo ON Foo').trim()).toBe('DROP INDEX IF EXISTS "IX_Foo";');
  });

  it('comments out a shape it cannot convert under a counted gap marker', () => {
    const out = convert('DROP INDEX [__mj].[Foo].[IX_Foo]');
    expect(out).toContain('-- NEEDS HAND AUTHORING: DROP INDEX');
    expect(out).not.toMatch(/^DROP INDEX/m);
  });
});

describe('CreateIndexRule — index names and ASC/DESC columns (issue #5567)', () => {
  it('quotes an unquoted index name and columns followed by ASC/DESC, and __mj_ columns', () => {
    expect(convert('CREATE INDEX IX_Foo_Name ON [dbo].[Foo] (Name ASC, __mj_CreatedAt DESC, [Code] DESC)').trim())
      .toBe('CREATE INDEX "IX_Foo_Name" ON dbo."Foo" ("Name" ASC, "__mj_CreatedAt" DESC, "Code" DESC);');
  });

  it('quotes an all-lower-case __mj_ column by its prefix', () => {
    expect(convert('CREATE INDEX IX_t ON [dbo].[t] (__mj_createdat DESC)').trim())
      .toBe('CREATE INDEX "IX_t" ON dbo."t" ("__mj_createdat" DESC);');
  });

  it('leaves lower-case columns and an already quoted name alone', () => {
    expect(convert('CREATE UNIQUE INDEX [UX_a] ON [dbo].[t] (id DESC, code)').trim())
      .toBe('CREATE UNIQUE INDEX "UX_a" ON dbo."t" (id DESC, code) NULLS NOT DISTINCT;');
  });

  it('coerces unparenthesized boolean comparisons in filtered index WHERE clauses (#5194)', () => {
    const ctx = CreateConversionContext('tsql', 'postgres');
    ctx.TableColumns.set('Item', new Map([['IsActive', 'BOOLEAN'], ['Priority', 'INTEGER']]));
    const sql = 'CREATE UNIQUE INDEX [UX_Item_Key] ON [__mj].[Item] ([Code]) INCLUDE ([Name]) WHERE [IsActive] = 1 AND [Priority] = 1';
    const out = rule.PostProcess!(sql, sql, ctx).trim();
    expect(out).toBe(
      'CREATE UNIQUE INDEX "UX_Item_Key" ON __mj."Item" ("Code") INCLUDE ("Name") NULLS NOT DISTINCT WHERE "IsActive" = TRUE AND "Priority" = 1;'
    );
  });
});
