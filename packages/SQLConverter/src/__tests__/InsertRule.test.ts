import { describe, it, expect } from 'vitest';
import { FoldSchemaRegistrationLiterals, InsertRule } from '../rules/InsertRule.js';
import { CreateConversionContext } from '../rules/types.js';

const rule = new InsertRule();
const context = CreateConversionContext('tsql', 'postgres');

function convert(sql: string): string {
  return rule.PostProcess!(sql, sql, context);
}

describe('InsertRule', () => {
  describe('metadata', () => {
    it('should have the correct name, priority, and applies-to types', () => {
      expect(rule.Name).toBe('InsertRule');
      expect(rule.Priority).toBe(50);
      expect(rule.AppliesTo).toEqual(['INSERT', 'UPDATE', 'DELETE']);
      expect(rule.BypassSqlglot).toBe(true);
    });
  });


  /**
   * `$`-expansion in the schema substitution (issue #3171).
   *
   * The sibling `ViewRule` had this exact line converted to a replacement
   * function by the #3171 sweep; `InsertRule` was missed, while the changeset
   * lists `@memberjunction/sql-converter` as fixed. Both sides matter here: the
   * `$1` back-reference is intentional and must survive, but `schema` is
   * configured data whose `$` must not be expanded.
   */
  describe('schema substitution ($-expansion, #3171)', () => {
    it('keeps the $1 back-reference working for a normal schema', () => {
      const ctx = CreateConversionContext('tsql', 'postgres');
      ctx.Schema = '__mj';
      const out = rule.PostProcess!('INSERT INTO __mj.vwUsers VALUES (1)', '', ctx);
      expect(out).toContain('__mj."vwUsers"');
    });

    it('does not expand a $-sequence in the configured schema name', () => {
      const ctx = CreateConversionContext('tsql', 'postgres');
      ctx.Schema = 'a$&b';
      const out = rule.PostProcess!('INSERT INTO a$&b.vwUsers VALUES (1)', '', ctx);
      // The schema must appear literally, never with the match spliced into it.
      expect(out).toContain('a$&b."vwUsers"');
    });
  });

  describe('identifier conversion', () => {
    it('should convert bracket identifiers in a simple INSERT', () => {
      const sql = "INSERT INTO [__mj].[Users] ([Name], [Email]) VALUES ('Alice', 'alice@example.com')";
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('"Name"');
      expect(result).toContain('"Email"');
      expect(result).not.toContain('[');
      expect(result).not.toContain(']');
    });
  });

  describe('N-prefix removal', () => {
    it('should remove N prefix from string literals', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Name]) VALUES (N'Hello World')";
      const result = convert(sql);
      expect(result).toContain("'Hello World'");
      expect(result).not.toMatch(/(?<![a-zA-Z])N'/);
    });

    it('should NOT corrupt words containing N like JOIN, IN, ON', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Name]) VALUES (N'JOIN IN ON')";
      const result = convert(sql);
      // The word JOIN should not be corrupted; the N' before the string should be removed
      expect(result).toContain("'JOIN IN ON'");
    });
  });

  describe('function conversions', () => {
    it('should convert GETUTCDATE() to NOW()', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([CreatedAt]) VALUES (GETUTCDATE())";
      const result = convert(sql);
      expect(result).toContain('NOW()');
      expect(result).not.toMatch(/GETUTCDATE/i);
    });

    it('should convert NEWID() to gen_random_uuid()', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([ID]) VALUES (NEWID())";
      const result = convert(sql);
      expect(result).toContain('gen_random_uuid()');
      expect(result).not.toMatch(/NEWID/i);
    });

    it('should convert NEWSEQUENTIALID() to gen_random_uuid()', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([ID]) VALUES (NEWSEQUENTIALID())";
      const result = convert(sql);
      expect(result).toContain('gen_random_uuid()');
      expect(result).not.toMatch(/NEWSEQUENTIALID/i);
    });

    it('should convert GETDATE() to NOW()', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([ModifiedAt]) VALUES (GETDATE())";
      const result = convert(sql);
      expect(result).toContain('NOW()');
      expect(result).not.toMatch(/GETDATE/i);
    });
  });

  describe('CAST type conversions', () => {
    it('should convert CAST(x AS UNIQUEIDENTIFIER) to CAST(x AS UUID)', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([ID]) VALUES (CAST('abc' AS UNIQUEIDENTIFIER))";
      const result = convert(sql);
      expect(result).toContain('AS UUID');
      expect(result).not.toMatch(/UNIQUEIDENTIFIER/i);
    });

    it('should convert CAST AS NVARCHAR(MAX) to CAST AS TEXT', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Data]) VALUES (CAST([Col] AS NVARCHAR(MAX)))";
      const result = convert(sql);
      expect(result).toContain('AS TEXT');
    });

    it('should convert CAST AS BIT to CAST AS BOOLEAN', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Flag]) VALUES (CAST(1 AS BIT))";
      const result = convert(sql);
      expect(result).toContain('AS BOOLEAN');
      expect(result).not.toMatch(/\bAS BIT\b/i);
    });
  });

  describe('COLLATE removal', () => {
    it('should remove COLLATE clauses', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Name]) VALUES ('test' COLLATE SQL_Latin1_General_CP1_CI_AS)";
      const result = convert(sql);
      expect(result).not.toMatch(/COLLATE/i);
    });
  });

  describe('UPDATE statements', () => {
    it('should convert UPDATE statement functions and identifiers', () => {
      const sql = "UPDATE [__mj].[Users] SET [ModifiedAt] = GETUTCDATE(), [Name] = N'Bob' WHERE [ID] = NEWID()";
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('NOW()');
      expect(result).toContain("'Bob'");
      expect(result).toContain('gen_random_uuid()');
    });
  });

  describe('DELETE statements', () => {
    it('should convert DELETE statement identifiers', () => {
      const sql = "DELETE FROM [__mj].[Foo] WHERE [ID] = CAST('abc' AS UNIQUEIDENTIFIER)";
      const result = convert(sql);
      expect(result).toContain('__mj."Foo"');
      expect(result).toContain('AS UUID');
    });
  });

  describe('output formatting', () => {
    it('should ensure output ends with semicolon and newline', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Name]) VALUES ('test')";
      const result = convert(sql);
      expect(result).toMatch(/;\n$/);
    });

    it('should not double semicolons if already present', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([Name]) VALUES ('test');";
      const result = convert(sql);
      expect(result).not.toContain(';;');
      expect(result).toMatch(/;\n$/);
    });

    it('should preserve multi-line format', () => {
      const sql = `INSERT INTO [__mj].[Foo]
  ([Name], [Value])
VALUES
  (N'Hello', GETUTCDATE())`;
      const result = convert(sql);
      expect(result).toContain('\n');
      expect(result).toContain("'Hello'");
      expect(result).toContain('NOW()');
    });
  });

  describe('multiple values', () => {
    it('should convert multiple values in one INSERT', () => {
      const sql = "INSERT INTO [__mj].[Foo] ([ID], [Name], [CreatedAt]) VALUES (NEWID(), N'Alice', GETUTCDATE())";
      const result = convert(sql);
      expect(result).toContain('gen_random_uuid()');
      expect(result).toContain("'Alice'");
      expect(result).toContain('NOW()');
    });
  });

  describe('UPDATE alias FROM pattern conversion', () => {
    it('should convert T-SQL UPDATE alias FROM table alias JOIN to PG syntax', () => {
      const sql = `UPDATE er
SET
\ter.DisplayName = NULL
FROM
\t[__mj].[EntityRelationship] er
INNER JOIN [__mj].[Entity] e1 ON er.EntityID = e1.ID
INNER JOIN [__mj].[Entity] e2 ON er.RelatedEntityID = e2.ID
WHERE
\te1.SchemaName = '__mj'
\tAND e2.SchemaName = '__mj'
\tAND er.DisplayName = e2.Name`;
      const result = convert(sql);
      // Should move table to UPDATE clause with AS alias
      expect(result).toContain('UPDATE __mj."EntityRelationship" AS er');
      // Should strip alias prefix from SET columns
      expect(result).toContain('"DisplayName" = NULL');
      expect(result).not.toMatch(/\ber\."DisplayName"\s*=\s*NULL/);
      // Should have comma-separated FROM (not JOINs)
      expect(result).toContain('__mj."Entity" e1');
      expect(result).toContain('__mj."Entity" e2');
      // JOIN conditions should be in WHERE
      expect(result).toContain('er."EntityID" = e1."ID"');
      expect(result).toContain('er."RelatedEntityID" = e2."ID"');
      // Original WHERE conditions preserved
      expect(result).toContain("e1.\"SchemaName\" = '__mj'");
      expect(result).not.toMatch(/\bINNER\s+JOIN\b/i);
    });

    it('should not modify UPDATE with direct table reference (no alias pattern)', () => {
      const sql = `UPDATE [__mj].[Users] SET [Name] = 'Bob' WHERE [ID] = '123'`;
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('"Name"');
      expect(result).not.toContain(' AS ');
    });

    it('should handle UPDATE alias FROM without JOINs', () => {
      const sql = `UPDATE e
SET e.Name = 'test'
FROM [__mj].[Entity] e
WHERE e.ID = '123'`;
      const result = convert(sql);
      expect(result).toContain('UPDATE __mj."Entity" AS e');
      expect(result).toContain('"Name" = ');
      // FROM should be removed (target is in UPDATE), WHERE preserved
      expect(result).toContain('WHERE');
      expect(result).not.toMatch(/\bFROM\b/i);
    });

    it('should keep a CTE join (bare name, no alias) in the rewritten FROM clause', () => {
      // Mirrors the ConversationDetail.Sequence backfill: UPDATE alias FROM table JOIN cte
      const sql = `WITH numbered AS (
    SELECT ID,
           ROW_NUMBER() OVER (PARTITION BY ConversationID
                              ORDER BY __mj_CreatedAt ASC, ID ASC) AS rn
    FROM [__mj].[ConversationDetail]
)
UPDATE cd
    SET cd.Sequence = numbered.rn
FROM [__mj].[ConversationDetail] cd
JOIN numbered ON numbered.ID = cd.ID`;
      const result = convert(sql);
      expect(result).toContain('UPDATE __mj."ConversationDetail" AS cd');
      // The CTE must survive as the FROM source — dropping it dangles numbered.rn
      expect(result).toMatch(/\bFROM\b[\s\S]*\bnumbered\b/);
      // The join condition must land in WHERE
      expect(result).toMatch(/\bWHERE\b[\s\S]*numbered\."ID"\s*=\s*cd\."ID"/);
    });

    it('should leave the statement unchanged when a join fragment cannot be parsed', () => {
      // A subquery join target is out of scope for the rewrite — corrupting the
      // statement by dropping the FROM clause would be a silent data bug.
      const sql = `UPDATE cd
    SET cd.Sequence = x.rn
FROM [__mj].[ConversationDetail] cd
JOIN (SELECT ID, 1 AS rn FROM [__mj].[ConversationDetail]) x ON x.ID = cd.ID`;
      const result = convert(sql);
      // The FROM clause (and the join source) must not be silently dropped
      expect(result).toMatch(/\bFROM\b/i);
      expect(result).toContain('cd');
      expect(result).toMatch(/\bJOIN\b/i);
    });
  });

  describe('__mj_ prefixed column quoting', () => {
    it('should quote __mj_UpdatedAt in UPDATE SET clause', () => {
      const sql = `UPDATE __mj."Entity" SET "Icon" = 'test', __mj_UpdatedAt = NOW() WHERE "ID" = '123'`;
      const result = convert(sql);
      expect(result).toContain('"__mj_UpdatedAt"');
      expect(result).not.toMatch(/(?<!")__mj_UpdatedAt/);
    });

    it('should quote __mj_CreatedAt in INSERT column list', () => {
      const sql = `INSERT INTO __mj."Foo" ("ID", __mj_CreatedAt) VALUES ('1', NOW())`;
      const result = convert(sql);
      expect(result).toContain('"__mj_CreatedAt"');
    });

    it('should not double-quote already-quoted __mj_ columns', () => {
      const sql = `UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW()`;
      const result = convert(sql);
      expect(result).toContain('"__mj_UpdatedAt"');
      expect(result).not.toContain('""__mj_UpdatedAt""');
    });

    it('should not quote __mj_ inside string literal values', () => {
      const sql = `INSERT INTO __mj."EntityField" ("ID", "Name", "__mj_CreatedAt") VALUES ('abc', '__mj_CreatedAt', NOW())`;
      const result = convert(sql);
      // The column name __mj_CreatedAt in the column list should be quoted
      expect(result).toContain('"__mj_CreatedAt"');
      // But the string value '__mj_CreatedAt' should remain unquoted inside the string literal
      expect(result).toContain("'__mj_CreatedAt'");
      expect(result).not.toContain("'\"__mj_CreatedAt\"'");
    });

    it('should not quote __mj_ inside string literal values in UPDATE SET', () => {
      const sql = `UPDATE __mj."EntityField" SET "Name" = '__mj_UpdatedAt', "__mj_UpdatedAt" = NOW() WHERE "ID" = '123'`;
      const result = convert(sql);
      // Column reference should be quoted
      expect(result).toContain('"__mj_UpdatedAt"');
      // String value should remain unquoted
      expect(result).toContain("'__mj_UpdatedAt'");
      expect(result).not.toContain("'\"__mj_UpdatedAt\"'");
    });
  });
});

// Issue #5838: the regex passes rewrote text inside string literals. A stored query or a
// description is data and must reach PostgreSQL unchanged; the code around it still converts.
describe('InsertRule — string literals pass through unchanged (issue #5838)', () => {
  it('keeps ISNULL, LEN, GETDATE() and N-prefixes inside a literal byte for byte', () => {
    const literal = "'SELECT ISNULL(a, 0), LEN(b), GETDATE(), N''x'' FROM t'";
    const out = convert(`INSERT INTO [__mj].[Query] ([ID], [SQL]) VALUES (NEWID(), N${literal})`);
    expect(out).toContain(literal);
    expect(out).toContain('gen_random_uuid()');
  });

  it('keeps a schema.Name reference inside a literal unquoted', () => {
    const out = convert("UPDATE [__mj].[Entity] SET [Description] = N'Uses __mj.User and GETDATE()' WHERE ISNULL([Name], '') = 'x'");
    expect(out).toContain("'Uses __mj.User and GETDATE()'");
    expect(out).toContain("COALESCE(");
  });

  it('still converts the same functions in code', () => {
    const out = convert("UPDATE [__mj].[Entity] SET [Name] = ISNULL([Name], N'') WHERE LEN([Name]) > 0");
    expect(out).toContain('COALESCE(');
    expect(out).toContain('LENGTH(');
    expect(out).not.toMatch(/\bISNULL\b|\bLEN\(/);
  });
});

// Issue #3166: PostgreSQL cannot DELETE FROM a CTE. The single-table dedup form deletes from the
// base table by ctid; any other shape is a counted gap rather than a silent pass-through.
describe('InsertRule — DELETE through a CTE (issue #3166)', () => {
  it('rewrites the ROW_NUMBER dedup form to a ctid delete on the base table', () => {
    const out = convert(';WITH d AS (SELECT ID, ROW_NUMBER() OVER (PARTITION BY Name ORDER BY ID) AS rn FROM [__mj].[Foo]) DELETE FROM d WHERE rn > 1;');
    expect(out.trim()).toBe(
      'WITH d AS (SELECT ctid AS mj_ctid, "ID", ROW_NUMBER() OVER (PARTITION BY "Name" ORDER BY "ID") AS rn FROM __mj."Foo") ' +
      'DELETE FROM __mj."Foo" WHERE ctid IN (SELECT mj_ctid FROM d WHERE rn > 1);'
    );
  });

  it('keeps leading blank and comment lines above the rewritten delete', () => {
    const out = convert('-- dedup\n\n  -- second note\n;WITH d AS (SELECT ID, ROW_NUMBER() OVER (PARTITION BY Name ORDER BY ID) AS rn FROM [__mj].[Foo]) DELETE FROM d WHERE rn > 1;');
    expect(out).toContain('-- dedup\n\n  -- second note\nWITH d AS (SELECT ctid AS mj_ctid,');
    expect(out).toContain('DELETE FROM __mj."Foo" WHERE ctid IN (SELECT mj_ctid FROM d WHERE rn > 1);');
  });

  it('qualifies ctid with the table alias', () => {
    const out = convert('WITH d AS (SELECT f.ID, ROW_NUMBER() OVER (PARTITION BY f.Name ORDER BY f.ID) AS rn FROM [__mj].[Foo] f) DELETE FROM d WHERE rn > 1');
    expect(out).toContain('SELECT f.ctid AS mj_ctid,');
    expect(out).toContain('DELETE FROM __mj."Foo" WHERE ctid IN (SELECT mj_ctid FROM d WHERE rn > 1)');
  });

  it('turns a CTE over a join into a counted gap', () => {
    const out = convert('WITH d AS (SELECT f.ID FROM __mj.Foo f INNER JOIN __mj.Bar b ON b.ID = f.BarID) DELETE FROM d');
    expect(out).toContain('-- NEEDS HAND AUTHORING: DELETE FROM CTE');
    expect(out).not.toMatch(/^DELETE/m);
  });

  it('leaves a DELETE that only reads a CTE alone', () => {
    const out = convert('WITH d AS (SELECT ID FROM __mj.Bar) DELETE FROM __mj.Foo WHERE ID IN (SELECT ID FROM d)');
    expect(out).not.toContain('ctid');
    expect(out).toContain('DELETE FROM __mj."Foo"');
  });
});

describe('InsertRule — DELETE through a CTE inside a larger batch (issue #3166)', () => {
  it('rewrites the DELETE after leading comments and keeps the statements that follow it', () => {
    const sql = [
      '-- 1. Remove duplicate memberships',
      'WITH NumberedDupes AS (',
      '    SELECT ID, ROW_NUMBER() OVER (PARTITION BY ListID, RecordID ORDER BY ID) AS RowNum',
      '    FROM [__mj].[ListDetail]',
      ')',
      'DELETE FROM NumberedDupes WHERE RowNum > 1;',
      '',
      "UPDATE [__mj].[ListDetail] SET [Status] = 'Active' WHERE [Status] IS NULL;",
    ].join('\n');
    const out = convert(sql);
    expect(out).toMatch(/^-- 1\. Remove duplicate memberships/);
    expect(out).toContain('DELETE FROM __mj."ListDetail" WHERE ctid IN (SELECT mj_ctid FROM "NumberedDupes" WHERE "RowNum" > 1);');
    expect(out).toContain(`UPDATE __mj."ListDetail" SET "Status" = 'Active'`);
  });
});

describe('InsertRule — V202611271804 JSON_MODIFY / JSON_QUERY / ISJSON backfill UPDATE', () => {
  it('transpiles the exact V202611271804 derived-agent SearchScopeAccess backfill UPDATE to valid PostgreSQL jsonb_set', () => {
    const sql = [
      'UPDATE a',
      'SET a.[Configuration] = CASE',
      "    WHEN a.[Configuration] IS NULL OR LTRIM(RTRIM(a.[Configuration])) = N''",
      '        THEN N\'{"scope":{"searchScopeAccess":"None"}}\'',
      '    WHEN ISJSON(a.[Configuration]) = 1',
      "        AND JSON_VALUE(a.[Configuration], '$.scope.searchScopeAccess') IS NULL",
      '        THEN JSON_MODIFY(',
      '            CASE',
      "                WHEN JSON_QUERY(a.[Configuration], '$.scope') IS NULL",
      "                    THEN JSON_MODIFY(a.[Configuration], '$.scope', JSON_QUERY(N'{}'))",
      '                ELSE a.[Configuration]',
      '            END,',
      "            '$.scope.searchScopeAccess',",
      "            N'None'",
      '        )',
      '    ELSE a.[Configuration]',
      'END',
      'FROM [__mj].[AIAgent] a',
      'WHERE a.[BaseAgentID] IS NOT NULL',
      "  AND COALESCE(a.[InstantiationMode], N'None') = N'None'",
      "  AND a.[SearchScopeAccess] = N'None';",
    ].join('\n');

    const out = convert(sql);

    // Zero unconverted T-SQL JSON functions
    expect(out).not.toMatch(/\bJSON_MODIFY\s*\(/i);
    expect(out).not.toMatch(/\bJSON_QUERY\s*\(/i);
    expect(out).not.toMatch(/\bJSON_VALUE\s*\(/i);
    expect(out).not.toMatch(/\bISJSON\s*\(/i);

    // Valid PostgreSQL UPDATE ... AS alias + jsonb_set + IS JSON + ::text CASE branch parity
    expect(out).toContain('UPDATE __mj."AIAgent" AS a');
    expect(out).toContain('("Configuration") IS JSON');
    expect(out).toContain(`("Configuration")::jsonb #>> '{scope,searchScopeAccess}' IS NULL`);
    expect(out).toContain(`("Configuration")::jsonb -> 'scope' IS NULL`);
    expect(out).toContain(`jsonb_set(("Configuration")::jsonb, '{scope}', ('{}')::jsonb, true)::text`);
    expect(out).toContain(`'{scope,searchScopeAccess}', to_jsonb('None'::text), true)::text`);
    expect(out).toContain('WHERE a."BaseAgentID" IS NOT NULL');
    expect(out).not.toContain('FROM __mj."AIAgent"');
  });
});

describe('InsertRule — mixed-case Open App schema registration folding (#5567 item 6)', () => {
  it('folds mixed-case Open App schema literals in Entity.SchemaName to lowercase', () => {
    const sql =
      "INSERT INTO [__mj].[Entity] ([ID], [Name], [SchemaName], [BaseTable]) VALUES ('1111', 'Common: People', '__mj_BizAppsCommon', 'Person'), ('2222', 'Common: Orgs', 'BizAppsCommon', 'Organization');";
    const out = convert(sql);
    expect(out).toContain("'__mj_bizappscommon'");
    expect(out).toContain("'bizappscommon'");
    expect(out).toContain("'Common: People'"); // Name column untouched
    expect(out).toContain("'Person'"); // BaseTable column untouched
  });

  it('folds mixed-case Open App schema literals in SchemaInfo.Name to lowercase', () => {
    const sql =
      "INSERT INTO [__mj].[SchemaInfo] ([ID], [Name], [EntityNamePrefix]) VALUES ('1111', '__mj_BizAppsCommon', 'Common: ');";
    const out = convert(sql);
    expect(out).toContain("'__mj_bizappscommon'");
    expect(out).toContain("'Common: '");
  });

  it('folds mixed-case schema literals in SchemaInfo.SchemaName INSERTs and WHERE/IF guards without mutating Entity.Name or unrelated tables (Opus R5 Med #14)', () => {
    const insertSql =
      "INSERT INTO [__mj].[SchemaInfo] ([ID], [SchemaName], [EntityNamePrefix]) VALUES ('1111', 'AppData', 'App: ');";
    const insertOut = convert(insertSql);
    expect(insertOut).toContain(`VALUES ('1111', 'appdata', 'App: ')`);

    const guardedPg = [
      `DO $$`,
      `BEGIN`,
      `  IF NOT EXISTS (SELECT 1 FROM __mj."SchemaInfo" WHERE "SchemaName" = 'AppData') THEN`,
      `    INSERT INTO __mj."SchemaInfo" ("ID", "SchemaName") VALUES ('1111', 'AppData');`,
      `  END IF;`,
      `END $$;`,
      `UPDATE __mj."Entity" SET "Description" = 'AppData' WHERE "SchemaName" = 'AppData' AND "Name" = 'AppData Records';`,
      `SELECT 1 FROM app."CustomTable" WHERE "SchemaName" = 'AppData';`,
    ].join('\n');
    const folded = FoldSchemaRegistrationLiterals(guardedPg);
    expect(folded).toContain(`FROM __mj."SchemaInfo" WHERE "SchemaName" = 'appdata'`);
    expect(folded).toContain(`INSERT INTO __mj."SchemaInfo" ("ID", "SchemaName") VALUES ('1111', 'appdata')`);
    expect(folded).toContain(`WHERE "SchemaName" = 'appdata' AND "Name" = 'AppData Records'`);
    expect(folded).toContain(`SET "Description" = 'AppData'`);
    // Unrelated table must NOT be rewritten
    expect(folded).toContain(`FROM app."CustomTable" WHERE "SchemaName" = 'AppData'`);
  });

  it('preserves __mj, __mj_UDT, and Flyway placeholders untouched', () => {
    const sql = [
      "INSERT INTO [__mj].[Entity] ([ID], [Name], [SchemaName]) VALUES ('1', 'Core', '__mj');",
      "INSERT INTO [__mj].[Entity] ([ID], [Name], [SchemaName]) VALUES ('2', 'UDT', '__mj_UDT');",
      "INSERT INTO [${mjSchema}].[Entity] ([ID], [Name], [SchemaName]) VALUES ('3', 'Placeholder', '${flyway:defaultSchema}');",
      "INSERT INTO [${mjSchema}].[SchemaInfo] ([ID], [Name]) VALUES ('4', '${mjSchema}');",
    ].join('\n');
    const out = convert(sql);
    expect(out).toContain("'__mj'");
    expect(out).toContain("'__mj_UDT'");
    expect(out).toContain("'${flyway:defaultSchema}'");
    expect(out).toContain("'${mjSchema}'");
  });
});
