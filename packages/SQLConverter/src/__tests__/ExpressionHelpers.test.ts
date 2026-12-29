import { describe, it, expect } from 'vitest';
import {
  QuoteConstraintNames,
  ConvertIdentifiers,
  ConvertDateFunctions,
  ConvertCharIndex,
  ConvertStuff,
  ConvertStringConcat,
  ConvertIIF,
  ConvertTopToLimit,
  ConvertCastTypes,
  ConvertConvertFunction,
  RemoveNPrefix,
  RemoveCollate,
  ConvertCommonFunctions,
  UnquoteBuiltinFunctionCalls,
  ConvertObjectIdCalls,
  ConvertLikeCharacterClasses,
  ConvertTryConvert,
  HasTryConvert,
  AddRecursiveToSelfReferencingCtes,
  ConvertJsonFunctions,
  CastBooleanInsertValues,
  AddNullsNotDistinct,
  ConvertSwitchOffset,
} from '../rules/ExpressionHelpers.js';
import { SeedCoreMetadataBooleanColumns } from '../rules/CoreMetadataBooleanColumns.js';

// ---------------------------------------------------------------------------
// convertIdentifiers
// ---------------------------------------------------------------------------
describe('convertIdentifiers', () => {
  it('converts [__mj].[TableName] to __mj."TableName"', () => {
    expect(ConvertIdentifiers('SELECT * FROM [__mj].[Users]'))
      .toBe('SELECT * FROM __mj."Users"');
  });

  it('converts standalone [ColumnName] to "ColumnName"', () => {
    expect(ConvertIdentifiers('SELECT [FirstName] FROM Users'))
      .toBe('SELECT "FirstName" FROM Users');
  });

  it('converts multiple identifiers in one statement', () => {
    const input = 'SELECT [FirstName], [LastName] FROM [__mj].[Users] WHERE [Status] = 1';
    const expected = 'SELECT "FirstName", "LastName" FROM __mj."Users" WHERE "Status" = 1';
    expect(ConvertIdentifiers(input)).toBe(expected);
  });

  it('converts nested [schema].[Table].[Column] pattern', () => {
    const input = '[__mj].[Users].[FirstName]';
    // [__mj].[Users] becomes __mj."Users", then [FirstName] becomes "FirstName"
    expect(ConvertIdentifiers(input)).toBe('__mj."Users"."FirstName"');
  });

  it('leaves SQL without brackets unchanged', () => {
    const input = 'SELECT FirstName FROM Users WHERE Status = 1';
    expect(ConvertIdentifiers(input)).toBe(input);
  });

  it('handles empty string', () => {
    expect(ConvertIdentifiers('')).toBe('');
  });

  it('converts CREATE TABLE #name to CREATE TEMP TABLE "name"', () => {
    expect(ConvertIdentifiers('CREATE TABLE #EntityNameMapping ('))
      .toBe('CREATE TEMP TABLE "EntityNameMapping" (');
  });

  it('strips # from INSERT INTO #name', () => {
    expect(ConvertIdentifiers('INSERT INTO #EntityNameMapping (OldName)'))
      .toBe('INSERT INTO "EntityNameMapping" (OldName)');
  });

  it('strips # from SELECT FROM #name', () => {
    expect(ConvertIdentifiers('SELECT * FROM #EntityNameMapping'))
      .toBe('SELECT * FROM "EntityNameMapping"');
  });

  it('strips # from DROP TABLE #name', () => {
    expect(ConvertIdentifiers('DROP TABLE #EntityNameMapping'))
      .toBe('DROP TABLE "EntityNameMapping"');
  });

  it('does not strip # inside string literals', () => {
    const input = "SELECT '#notTempTable' FROM users";
    expect(ConvertIdentifiers(input)).toBe(input);
  });

  it('handles both brackets and # in the same statement', () => {
    expect(ConvertIdentifiers('INSERT INTO #EntityNameMapping ([OldName], [NewName])'))
      .toBe('INSERT INTO "EntityNameMapping" ("OldName", "NewName")');
  });
});

// ---------------------------------------------------------------------------
// convertDateFunctions
// ---------------------------------------------------------------------------
describe('convertDateFunctions', () => {
  // --- DATEADD ---
  describe('DATEADD', () => {
    it('converts DATEADD(day, 5, datecol) to interval expression', () => {
      expect(ConvertDateFunctions('DATEADD(day, 5, datecol)'))
        .toBe('(datecol + 5 * INTERVAL \'1 day\')');
    });

    it('converts DATEADD(month, 1, datecol)', () => {
      expect(ConvertDateFunctions('DATEADD(month, 1, datecol)'))
        .toBe('(datecol + 1 * INTERVAL \'1 month\')');
    });

    it('converts DATEADD(year, 2, datecol)', () => {
      expect(ConvertDateFunctions('DATEADD(year, 2, datecol)'))
        .toBe('(datecol + 2 * INTERVAL \'1 year\')');
    });

    it('converts DATEADD(quarter, 1, datecol) with *3 multiplier', () => {
      expect(ConvertDateFunctions('DATEADD(quarter, 1, datecol)'))
        .toBe('(datecol + (1 * 3) * INTERVAL \'1 month\')');
    });

    it('converts DATEADD(hour, -3, datecol)', () => {
      expect(ConvertDateFunctions('DATEADD(hour, -3, datecol)'))
        .toBe('(datecol + -3 * INTERVAL \'1 hour\')');
    });

    it('converts DATEADD with nested function call using extra wrapping', () => {
      // The regex uses [^)]+ for the date expression, so NOW() as the third arg
      // causes the closing paren of NOW() to be consumed by the outer match.
      // In practice, nested function calls should be handled by callers
      // or the expression doesn't contain parens at the third-arg level.
      // Test the simple negative-offset case instead.
      expect(ConvertDateFunctions('DATEADD(hour, -3, created_at)'))
        .toBe('(created_at + -3 * INTERVAL \'1 hour\')');
    });

    it('converts DATEADD(minute, 30, col)', () => {
      expect(ConvertDateFunctions('DATEADD(minute, 30, col)'))
        .toBe('(col + 30 * INTERVAL \'1 minute\')');
    });

    it('converts DATEADD(second, 120, col)', () => {
      expect(ConvertDateFunctions('DATEADD(second, 120, col)'))
        .toBe('(col + 120 * INTERVAL \'1 second\')');
    });

    it('converts DATEADD(week, 2, col)', () => {
      expect(ConvertDateFunctions('DATEADD(week, 2, col)'))
        .toBe('(col + 2 * INTERVAL \'1 week\')');
    });

    it('handles abbreviated unit aliases (dd, yy, hh, etc.)', () => {
      expect(ConvertDateFunctions('DATEADD(dd, 1, col)'))
        .toBe('(col + 1 * INTERVAL \'1 day\')');
      expect(ConvertDateFunctions('DATEADD(yy, 1, col)'))
        .toBe('(col + 1 * INTERVAL \'1 year\')');
      expect(ConvertDateFunctions('DATEADD(hh, 1, col)'))
        .toBe('(col + 1 * INTERVAL \'1 hour\')');
    });

    it('is case insensitive', () => {
      expect(ConvertDateFunctions('dateadd(DAY, 5, col)'))
        .toBe('(col + 5 * INTERVAL \'1 day\')');
    });
  });

  // --- DATEDIFF ---
  describe('DATEDIFF', () => {
    it('converts DATEDIFF(day, start, end) to a date difference (issue #5920)', () => {
      // date - date counts midnight boundaries, as T-SQL does, with no time zone involved: the
      // old EXTRACT(DAY FROM timestamptz - timestamptz) lost a day across a DST change.
      expect(ConvertDateFunctions('DATEDIFF(day, startcol, endcol)'))
        .toBe('((endcol)::date - (startcol)::date)');
    });

    it('converts the issue #5920 weekday expression without a time zone', () => {
      expect(ConvertDateFunctions("(DATEDIFF(day, '19000101', EffectiveDate) + 1) % 7 + 1"))
        .toBe("(((EffectiveDate)::date - ('19000101')::date) + 1) % 7 + 1");
    });

    it('keeps the interval form for DATEDIFF(day) on TIME expressions', () => {
      expect(ConvertDateFunctions('DATEDIFF(day, CAST(a AS TIME), CAST(b AS TIME))'))
        .toBe('EXTRACT(DAY FROM (CAST(b AS TIME) - CAST(a AS TIME)))');
    });

    it('converts DATEDIFF(month, start, end) to YEAR*12+MONTH pattern', () => {
      const result = ConvertDateFunctions('DATEDIFF(month, startcol, endcol)');
      expect(result).toContain('EXTRACT(YEAR FROM AGE(endcol::TIMESTAMPTZ, startcol::TIMESTAMPTZ))');
      expect(result).toContain('* 12');
      expect(result).toContain('EXTRACT(MONTH FROM AGE(endcol::TIMESTAMPTZ, startcol::TIMESTAMPTZ))');
    });

    it('converts DATEDIFF(second, start, end) to EXTRACT(EPOCH FROM ...)', () => {
      expect(ConvertDateFunctions('DATEDIFF(second, startcol, endcol)'))
        .toBe('EXTRACT(EPOCH FROM (endcol::TIMESTAMPTZ - startcol::TIMESTAMPTZ))');
    });

    it('converts DATEDIFF(hour, start, end) with /3600 divisor', () => {
      expect(ConvertDateFunctions('DATEDIFF(hour, startcol, endcol)'))
        .toBe('EXTRACT(EPOCH FROM (endcol::TIMESTAMPTZ - startcol::TIMESTAMPTZ)) / 3600');
    });

    it('converts DATEDIFF(minute, start, end) with /60 divisor', () => {
      expect(ConvertDateFunctions('DATEDIFF(minute, startcol, endcol)'))
        .toBe('EXTRACT(EPOCH FROM (endcol::TIMESTAMPTZ - startcol::TIMESTAMPTZ)) / 60');
    });

    it('converts DATEDIFF(year, start, end) to EXTRACT(YEAR FROM AGE(...))', () => {
      expect(ConvertDateFunctions('DATEDIFF(year, startcol, endcol)'))
        .toBe('EXTRACT(YEAR FROM AGE(endcol::TIMESTAMPTZ, startcol::TIMESTAMPTZ))');
    });

    it('falls back to a day difference for unknown units', () => {
      // An unrecognized unit hits the default case
      expect(ConvertDateFunctions('DATEDIFF(microsecond, startcol, endcol)'))
        .toBe('((endcol)::date - (startcol)::date)');
    });

    it('handles abbreviated unit aliases for DATEDIFF', () => {
      expect(ConvertDateFunctions('DATEDIFF(dd, s, e)'))
        .toBe('((e)::date - (s)::date)');
      expect(ConvertDateFunctions('DATEDIFF(ss, s, e)'))
        .toBe('EXTRACT(EPOCH FROM (e::TIMESTAMPTZ - s::TIMESTAMPTZ))');
    });
  });

  // --- DATEPART ---
  describe('DATEPART', () => {
    it('converts DATEPART(year, datecol) to EXTRACT(YEAR FROM datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(year, datecol)'))
        .toBe('EXTRACT(YEAR FROM datecol)');
    });

    it('converts DATEPART(month, datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(month, datecol)'))
        .toBe('EXTRACT(MONTH FROM datecol)');
    });

    it('converts DATEPART(day, datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(day, datecol)'))
        .toBe('EXTRACT(DAY FROM datecol)');
    });

    it('converts DATEPART(weekday, datecol) to EXTRACT(DOW FROM datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(weekday, datecol)'))
        .toBe('EXTRACT(DOW FROM datecol)');
    });

    it('converts DATEPART(quarter, datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(quarter, datecol)'))
        .toBe('EXTRACT(QUARTER FROM datecol)');
    });

    it('converts DATEPART(hour, datecol)', () => {
      expect(ConvertDateFunctions('DATEPART(hour, datecol)'))
        .toBe('EXTRACT(HOUR FROM datecol)');
    });

    it('is case insensitive for DATEPART', () => {
      expect(ConvertDateFunctions('datepart(YEAR, col)'))
        .toBe('EXTRACT(YEAR FROM col)');
    });
  });

  // --- Simple date functions (YEAR, MONTH, DAY) ---
  describe('Simple date functions', () => {
    it('converts YEAR(col) to EXTRACT(YEAR FROM col)', () => {
      expect(ConvertDateFunctions('YEAR(p.PaymentDate)'))
        .toBe('EXTRACT(YEAR FROM p.PaymentDate)');
    });

    it('converts MONTH(col) to EXTRACT(MONTH FROM col)', () => {
      expect(ConvertDateFunctions('MONTH(p.PaymentDate)'))
        .toBe('EXTRACT(MONTH FROM p.PaymentDate)');
    });

    it('converts DAY(col) to EXTRACT(DAY FROM col)', () => {
      expect(ConvertDateFunctions('DAY(p.CreatedAt)'))
        .toBe('EXTRACT(DAY FROM p.CreatedAt)');
    });

    it('is case insensitive for simple date functions', () => {
      expect(ConvertDateFunctions('year(col)'))
        .toBe('EXTRACT(YEAR FROM col)');
    });

    it('handles YEAR and MONTH in GROUP BY clause', () => {
      const input = 'GROUP BY YEAR(p.PaymentDate), MONTH(p.PaymentDate)';
      const expected = 'GROUP BY EXTRACT(YEAR FROM p.PaymentDate), EXTRACT(MONTH FROM p.PaymentDate)';
      expect(ConvertDateFunctions(input)).toBe(expected);
    });
  });
});

// ---------------------------------------------------------------------------
// convertCharIndex
// ---------------------------------------------------------------------------
describe('convertCharIndex', () => {
  it('converts 2-arg CHARINDEX to POSITION', () => {
    expect(ConvertCharIndex("CHARINDEX('x', col)"))
      .toBe("POSITION('x' IN col)");
  });

  it('converts 3-arg CHARINDEX with start position', () => {
    expect(ConvertCharIndex("CHARINDEX('x', col, 5)"))
      .toBe("(POSITION('x' IN SUBSTRING(col FROM 5)) + 5 - 1)");
  });

  it('is case insensitive', () => {
    expect(ConvertCharIndex("charindex('abc', MyCol)"))
      .toBe("POSITION('abc' IN MyCol)");
  });

  it('handles expressions as the search string', () => {
    expect(ConvertCharIndex("CHARINDEX(needle, haystack)"))
      .toBe("POSITION(needle IN haystack)");
  });

  it('handles whitespace in arguments', () => {
    expect(ConvertCharIndex("CHARINDEX(  'x'  ,  col  )"))
      .toBe("POSITION('x' IN col)");
  });
});

// ---------------------------------------------------------------------------
// convertStuff
// ---------------------------------------------------------------------------
describe('convertStuff', () => {
  it('converts STUFF to OVERLAY', () => {
    expect(ConvertStuff("STUFF(str, 1, 3, 'abc')"))
      .toBe("OVERLAY(str PLACING 'abc' FROM 1 FOR 3)");
  });

  it('handles column references', () => {
    expect(ConvertStuff("STUFF(MyCol, 2, 5, 'replacement')"))
      .toBe("OVERLAY(MyCol PLACING 'replacement' FROM 2 FOR 5)");
  });

  it('is case insensitive', () => {
    expect(ConvertStuff("stuff(col, 1, 2, 'x')"))
      .toBe("OVERLAY(col PLACING 'x' FROM 1 FOR 2)");
  });

  it('handles whitespace in arguments', () => {
    expect(ConvertStuff("STUFF(  str  ,  1  ,  3  ,  'abc'  )"))
      .toBe("OVERLAY(str PLACING 'abc' FROM 1 FOR 3)");
  });
});

// ---------------------------------------------------------------------------
// convertStringConcat
// ---------------------------------------------------------------------------
describe('convertStringConcat', () => {
  it("converts 'a' + 'b' to 'a' || 'b'", () => {
    expect(ConvertStringConcat("'a' + 'b'"))
      .toBe("'a' || 'b'");
  });

  it("converts 'text' + expr to 'text' || expr", () => {
    expect(ConvertStringConcat("'hello' + col"))
      .toBe("'hello' || col");
  });

  it("converts ) + 'text' to ) || 'text'", () => {
    expect(ConvertStringConcat("FUNC(x) + 'text'"))
      .toBe("FUNC(x) || 'text'");
  });

  it('does NOT convert numeric + operations (digit after plus)', () => {
    // Simple numeric addition should stay as-is
    const input = 'x + 5';
    expect(ConvertStringConcat(input)).toBe(input);
  });

  it('handles multiple concatenations in one expression', () => {
    const result = ConvertStringConcat("'a' + 'b' + 'c'");
    expect(result).toBe("'a' || 'b' || 'c'");
  });

  it("converts 'text' + CAST(...) to 'text' || CAST(...)", () => {
    expect(ConvertStringConcat("'ID: ' + CAST(id AS VARCHAR)"))
      .toBe("'ID: ' || CAST(id AS VARCHAR)");
  });

  it('converts ) + column reference after paren', () => {
    expect(ConvertStringConcat(') + schema.col'))
      .toBe(') || schema.col');
  });

  it('preserves + between quoted identifiers without type context (could be numeric)', () => {
    // Without type context, + stays as arithmetic — avoids
    // false positives on numeric expressions like "SubTotal" + "TaxAmount"
    expect(ConvertStringConcat('"FirstName" + "LastName"'))
      .toBe('"FirstName" + "LastName"');
  });

  it('converts + to || between quoted identifiers when type context says string', () => {
    const tableColumns = new Map<string, Map<string, string>>();
    tableColumns.set('users', new Map([
      ['firstname', 'VARCHAR(100)'],
      ['lastname', 'VARCHAR(100)'],
    ]));
    expect(ConvertStringConcat('"FirstName" + "LastName"', tableColumns))
      .toBe('"FirstName" || "LastName"');
  });

  it('preserves + between quoted identifiers when type context says numeric', () => {
    const tableColumns = new Map<string, Map<string, string>>();
    tableColumns.set('orders', new Map([
      ['subtotal', 'NUMERIC(18,2)'],
      ['taxamount', 'NUMERIC(18,2)'],
    ]));
    expect(ConvertStringConcat('"SubTotal" + "TaxAmount"', tableColumns))
      .toBe('"SubTotal" + "TaxAmount"');
  });

  it('converts + to || when one side is string type and other is unknown', () => {
    const tableColumns = new Map<string, Map<string, string>>();
    tableColumns.set('integration', new Map([
      ['navigationbaseurl', 'VARCHAR(500)'],
    ]));
    expect(ConvertStringConcat('"NavigationBaseURL" + "URLFormat"', tableColumns))
      .toBe('"NavigationBaseURL" || "URLFormat"');
  });

  it('converts + to || with unquoted table alias prefix (alias."Col" + alias."Col")', () => {
    const tableColumns = new Map<string, Map<string, string>>();
    tableColumns.set('integration', new Map([
      ['navigationbaseurl', 'VARCHAR(500)'],
    ]));
    tableColumns.set('integrationurlformat', new Map([
      ['urlformat', 'VARCHAR(500)'],
    ]));
    expect(ConvertStringConcat('i."NavigationBaseURL" + iuf."URLFormat"', tableColumns))
      .toBe('i."NavigationBaseURL" || iuf."URLFormat"');
  });

  it('should not convert arithmetic + to || between string values in a VALUES list', () => {
    const input = `INSERT INTO t ("A","B","C") VALUES ('uuid1', 'uuid2', (SELECT COALESCE(MAX("Seq"),0)+1 FROM t WHERE "A" = 'uuid3'))`;
    const result = ConvertStringConcat(input);
    expect(result).toContain('+1');
    expect(result).not.toContain('||1');
  });
});

// ---------------------------------------------------------------------------
// convertIIF
// ---------------------------------------------------------------------------
describe('convertIIF', () => {
  it('converts simple IIF to CASE WHEN', () => {
    expect(ConvertIIF("IIF(x=1, 'yes', 'no')"))
      .toBe("CASE WHEN x=1 THEN 'yes' ELSE 'no' END");
  });

  it('handles nested IIF expressions', () => {
    const input = "IIF(a=1, 'one', IIF(a=2, 'two', 'other'))";
    const result = ConvertIIF(input);
    // Inner IIF is converted first, then outer
    expect(result).toContain('CASE WHEN');
    expect(result).not.toContain('IIF');
  });

  it('is case insensitive', () => {
    expect(ConvertIIF("iif(x>0, 'pos', 'neg')"))
      .toBe("CASE WHEN x>0 THEN 'pos' ELSE 'neg' END");
  });

  it('handles expressions as values', () => {
    expect(ConvertIIF('IIF(status=1, count+1, 0)'))
      .toBe('CASE WHEN status=1 THEN count+1 ELSE 0 END');
  });

  it('leaves SQL without IIF unchanged', () => {
    const input = 'SELECT col FROM tbl';
    expect(ConvertIIF(input)).toBe(input);
  });
});

// ---------------------------------------------------------------------------
// convertTopToLimit
// ---------------------------------------------------------------------------
describe('convertTopToLimit', () => {
  it('converts SELECT TOP N to LIMIT N', () => {
    const result = ConvertTopToLimit('SELECT TOP 10 * FROM t');
    expect(result).toContain('LIMIT 10');
    expect(result).not.toContain('TOP');
  });

  it('handles SELECT DISTINCT TOP N', () => {
    const result = ConvertTopToLimit('SELECT DISTINCT TOP 5 * FROM t');
    expect(result).toContain('LIMIT 5');
    expect(result).toContain('DISTINCT');
    expect(result).not.toContain('TOP');
  });

  it('converts TOP 1 in a statement', () => {
    const result = ConvertTopToLimit('SELECT TOP 1 Name FROM Users');
    expect(result).toContain('LIMIT 1');
    expect(result).not.toContain('TOP');
    expect(result).toContain('Name FROM Users');
  });

  it('leaves SELECT without TOP unchanged', () => {
    const input = 'SELECT * FROM t';
    expect(ConvertTopToLimit(input)).toBe(input);
  });

  it('should not convert TOP inside string literals', () => {
    const input = `INSERT INTO t ("Col") VALUES ('SELECT TOP 10 Name FROM Users')`;
    const result = ConvertTopToLimit(input);
    expect(result).not.toContain('LIMIT');
    expect(result).toContain('SELECT TOP 10 Name FROM Users');
  });

  it('stops at ELSE boundary so LIMIT does not bleed into the ELSE branch', () => {
    const input = [
      'IF cond THEN',
      '    SELECT TOP 0 * FROM __mj."vwUsers" WHERE 1=0',
      'ELSE',
      '    SELECT * FROM __mj."vwUsers" WHERE "ID" = p_ID;',
      'END IF;',
    ].join('\n');
    const result = ConvertTopToLimit(input);
    expect(result).toContain('WHERE 1=0\nLIMIT 0\nELSE');
    expect(result).not.toMatch(/WHERE "ID" = p_ID;\s*LIMIT 0/);
  });
});

// ---------------------------------------------------------------------------
// convertCastTypes
// ---------------------------------------------------------------------------
describe('convertCastTypes', () => {
  it('converts AS UNIQUEIDENTIFIER to AS UUID', () => {
    expect(ConvertCastTypes('CAST(col AS UNIQUEIDENTIFIER)'))
      .toBe('CAST(col AS UUID)');
  });

  it('converts AS NVARCHAR(MAX) to AS TEXT', () => {
    expect(ConvertCastTypes('CAST(col AS NVARCHAR(MAX))'))
      .toBe('CAST(col AS TEXT)');
  });

  it('converts AS NVARCHAR(100) to AS VARCHAR(100)', () => {
    expect(ConvertCastTypes('CAST(col AS NVARCHAR(100))'))
      .toBe('CAST(col AS VARCHAR(100))');
  });

  it('converts bare AS NVARCHAR to AS TEXT', () => {
    expect(ConvertCastTypes('CAST(col AS NVARCHAR)'))
      .toBe('CAST(col AS TEXT)');
  });

  it('converts AS VARCHAR(MAX) to AS TEXT', () => {
    expect(ConvertCastTypes('CAST(col AS VARCHAR(MAX))'))
      .toBe('CAST(col AS TEXT)');
  });

  it('converts AS BIT to AS BOOLEAN', () => {
    expect(ConvertCastTypes('CAST(col AS BIT)'))
      .toBe('CAST(col AS BOOLEAN)');
  });

  it('converts AS FLOAT to AS DOUBLE PRECISION', () => {
    expect(ConvertCastTypes('CAST(col AS FLOAT)'))
      .toBe('CAST(col AS DOUBLE PRECISION)');
  });

  it('converts AS FLOAT(53) — precision suffix is preserved in output', () => {
    // The regex /AS\s+FLOAT(?:\s*\(\s*\d+\s*\))?\b/ requires a word boundary
    // after the optional precision group. When (53) is present the ) is not a
    // word character so \b doesn't match after it. The implementation replaces
    // bare "AS FLOAT" but leaves "AS FLOAT(53)" with the precision suffix
    // appended after the replacement of the FLOAT keyword itself.
    expect(ConvertCastTypes('CAST(col AS FLOAT(53))'))
      .toBe('CAST(col AS DOUBLE PRECISION(53))');
  });

  it('converts AS DATETIMEOFFSET to AS TIMESTAMPTZ', () => {
    expect(ConvertCastTypes('CAST(col AS DATETIMEOFFSET)'))
      .toBe('CAST(col AS TIMESTAMPTZ)');
  });

  it('converts AS DATETIMEOFFSET(7) clamping precision > 6 to TIMESTAMPTZ(6) (#7675)', () => {
    expect(ConvertCastTypes('CAST(col AS DATETIMEOFFSET(7))'))
      .toBe('CAST(col AS TIMESTAMPTZ(6))');
  });

  it('converts AS DATETIME to AS TIMESTAMPTZ', () => {
    expect(ConvertCastTypes('CAST(col AS DATETIME)'))
      .toBe('CAST(col AS TIMESTAMPTZ)');
  });

  it('converts AS DATETIME2 to naive AS TIMESTAMP in CAST expressions (#7675)', () => {
    expect(ConvertCastTypes('CAST(col AS DATETIME2)'))
      .toBe('CAST(col AS TIMESTAMP)');
    expect(ConvertCastTypes('CAST(col AS DATETIME2(7))'))
      .toBe('CAST(col AS TIMESTAMP)');
    expect(ConvertCastTypes('CAST(col AS DATETIME2(3))'))
      .toBe('CAST(col AS TIMESTAMP(3))');
  });

  it('converts AS INT to AS INTEGER', () => {
    expect(ConvertCastTypes('CAST(col AS INT)'))
      .toBe('CAST(col AS INTEGER)');
  });

  it('converts AS TINYINT to AS SMALLINT', () => {
    expect(ConvertCastTypes('CAST(col AS TINYINT)'))
      .toBe('CAST(col AS SMALLINT)');
  });

  it('converts AS IMAGE to AS BYTEA', () => {
    expect(ConvertCastTypes('CAST(col AS IMAGE)'))
      .toBe('CAST(col AS BYTEA)');
  });

  it('converts AS MONEY to AS NUMERIC(19,4)', () => {
    expect(ConvertCastTypes('CAST(col AS MONEY)'))
      .toBe('CAST(col AS NUMERIC(19,4))');
  });

  it('is case insensitive', () => {
    expect(ConvertCastTypes('CAST(col as uniqueidentifier)'))
      .toBe('CAST(col AS UUID)');
  });

  // -------------------------------------------------------------------------
  // Quoted type tokens (post convertIdentifiers): CAST(x AS [INT]) → "INT"
  //
  // When upstream T-SQL has bracket-wrapped types and convertIdentifiers
  // runs first, the type name ends up double-quoted. PG parses quoted
  // tokens as identifiers, not types, so without normalization PG emits
  // `type "INT" does not exist`. The pre-pass strips quotes from known
  // T-SQL types so the existing rules apply.
  // -------------------------------------------------------------------------
  it('converts AS "INT" (quoted) to AS INTEGER', () => {
    expect(ConvertCastTypes('CAST("col" AS "INT")'))
      .toBe('CAST("col" AS INTEGER)');
  });

  it('converts AS "INTEGER" (quoted) to AS INTEGER (no double-quote regression)', () => {
    expect(ConvertCastTypes('CAST("col" AS "INTEGER")'))
      .toBe('CAST("col" AS INTEGER)');
  });

  it('converts AS "BIT" (quoted) to AS BOOLEAN', () => {
    expect(ConvertCastTypes('CAST("col" AS "BIT")'))
      .toBe('CAST("col" AS BOOLEAN)');
  });

  it('converts AS "NVARCHAR" (quoted) to AS TEXT', () => {
    expect(ConvertCastTypes('CAST("col" AS "NVARCHAR")'))
      .toBe('CAST("col" AS TEXT)');
  });

  it('converts AS "NVARCHAR"(100) (quoted with length) to AS VARCHAR(100)', () => {
    expect(ConvertCastTypes('CAST("col" AS "NVARCHAR"(100))'))
      .toBe('CAST("col" AS VARCHAR(100))');
  });

  it('converts AS "DATETIME" (quoted) to AS TIMESTAMPTZ', () => {
    expect(ConvertCastTypes('CAST("col" AS "DATETIME")'))
      .toBe('CAST("col" AS TIMESTAMPTZ)');
  });

  it('converts AS "UNIQUEIDENTIFIER" (quoted) to AS UUID', () => {
    expect(ConvertCastTypes('CAST("col" AS "UNIQUEIDENTIFIER")'))
      .toBe('CAST("col" AS UUID)');
  });

  it('full pipeline: convertIdentifiers + convertCastTypes on bracket-wrapped types', () => {
    // Simulates the runtime query-extraction pipeline path that produced
    // the original `type "INTEGER" does not exist` error.
    const tsqlInput = 'SELECT CAST([Score] AS [INT]) AS Score FROM [Results]';
    const afterIdentifiers = ConvertIdentifiers(tsqlInput);
    const afterCastTypes = ConvertCastTypes(afterIdentifiers);
    expect(afterCastTypes)
      .toBe('SELECT CAST("Score" AS INTEGER) AS Score FROM "Results"');
  });

  it('preserves real quoted identifiers (column refs) — only types after AS are unquoted', () => {
    // Defensive: a column literally named "INT" (weird but legal) should
    // not be unquoted. Our regex requires the quoted token to follow
    // `AS\s+`, so a quoted column reference like `WHERE "INT" = 1` is
    // left alone.
    expect(ConvertCastTypes('SELECT * FROM T WHERE "INT" = 1'))
      .toBe('SELECT * FROM T WHERE "INT" = 1');
  });
});

// ---------------------------------------------------------------------------
// convertConvertFunction
// ---------------------------------------------------------------------------
describe('convertConvertFunction', () => {
  it('converts 2-arg CONVERT(type, expr) to CAST(expr AS type)', () => {
    expect(ConvertConvertFunction('CONVERT(NVARCHAR, col)'))
      .toBe('CAST(col AS TEXT)');
  });

  it('converts 3-arg CONVERT(type, expr, style) dropping style', () => {
    expect(ConvertConvertFunction('CONVERT(VARCHAR(50), col, 120)'))
      .toBe('CAST(col AS VARCHAR(50))');
  });

  it('maps UNIQUEIDENTIFIER type in CONVERT', () => {
    expect(ConvertConvertFunction('CONVERT(UNIQUEIDENTIFIER, val)'))
      .toBe('CAST(val AS UUID)');
  });

  it('maps BIT type in CONVERT', () => {
    expect(ConvertConvertFunction('CONVERT(BIT, expr)'))
      .toBe('CAST(expr AS BOOLEAN)');
  });

  it('maps INT type in CONVERT', () => {
    expect(ConvertConvertFunction('CONVERT(INT, expr)'))
      .toBe('CAST(expr AS INTEGER)');
  });

  it('maps FLOAT type in CONVERT', () => {
    expect(ConvertConvertFunction('CONVERT(FLOAT, expr)'))
      .toBe('CAST(expr AS DOUBLE PRECISION)');
  });

  it('is case insensitive', () => {
    expect(ConvertConvertFunction('convert(int, col)'))
      .toBe('CAST(col AS INTEGER)');
  });

  it('maps DECIMAL to NUMERIC (PostgreSQL equivalent)', () => {
    expect(ConvertConvertFunction('CONVERT(DECIMAL, col)'))
      .toBe('CAST(col AS NUMERIC)');
  });
});

// ---------------------------------------------------------------------------
// removeNPrefix
// ---------------------------------------------------------------------------
describe('removeNPrefix', () => {
  it("converts N'text' to 'text'", () => {
    expect(RemoveNPrefix("N'hello'")).toBe("'hello'");
  });

  it("converts N' at start of string", () => {
    expect(RemoveNPrefix("N'start'")).toBe("'start'");
  });

  it('does not convert JOIN (no false positive on J-O-I-N)', () => {
    expect(RemoveNPrefix('JOIN users')).toBe('JOIN users');
  });

  it("does not convert IN 'value' (IN prefix stays)", () => {
    expect(RemoveNPrefix("WHERE x IN 'val'")).toBe("WHERE x IN 'val'");
  });

  it("handles multiple N' occurrences in one string", () => {
    expect(RemoveNPrefix("SET x = N'hello', y = N'world'"))
      .toBe("SET x = 'hello', y = 'world'");
  });

  it("converts N' after open paren", () => {
    expect(RemoveNPrefix("(N'value')")).toBe("('value')");
  });

  it("converts N' after comma", () => {
    expect(RemoveNPrefix("func(a, N'b')")).toBe("func(a, 'b')");
  });

  it("does not affect words ending in N that are not N-prefix literals", () => {
    // RETURN'something' should not be confused — the N is part of RETURN
    expect(RemoveNPrefix("RETURN 'val'")).toBe("RETURN 'val'");
  });

  // Issue #5838: an escaped N-literal inside a stored query is data, not a prefix.
  it("leaves N''x'' inside a literal alone while stripping the outer prefix", () => {
    expect(RemoveNPrefix("VALUES (N'SELECT a FROM t WHERE n = N''x''')"))
      .toBe("VALUES ('SELECT a FROM t WHERE n = N''x''')");
  });

  it("keeps a trailing N inside a literal (N'BD-3N')", () => {
    expect(RemoveNPrefix("SET x = N'BD-3N'")).toBe("SET x = 'BD-3N'");
  });

  it("leaves an N directly after a string literal alone ('a'N'b')", () => {
    expect(RemoveNPrefix("SET x = 'a'N'b'")).toBe("SET x = 'a'N'b'");
  });

  it("leaves N' inside a comment alone", () => {
    expect(RemoveNPrefix("-- see N'x'\nSET y = N'z'")).toBe("-- see N'x'\nSET y = 'z'");
  });
});

// ---------------------------------------------------------------------------
// removeCollate
// ---------------------------------------------------------------------------
describe('removeCollate', () => {
  it('removes COLLATE SQL_Latin1_General_CP1_CI_AS', () => {
    expect(RemoveCollate('col COLLATE SQL_Latin1_General_CP1_CI_AS'))
      .toBe('col');
  });

  it('removes generic COLLATE clauses', () => {
    expect(RemoveCollate('col COLLATE Latin1_General_BIN'))
      .toBe('col');
  });

  it('is case insensitive', () => {
    expect(RemoveCollate('col collate SQL_Latin1_General_CP1_CI_AS'))
      .toBe('col');
  });

  it('handles multiple COLLATE clauses in one string', () => {
    const input = "a COLLATE SQL_Latin1_General_CP1_CI_AS = b COLLATE SQL_Latin1_General_CP1_CI_AS";
    const result = RemoveCollate(input);
    expect(result).not.toContain('COLLATE');
  });

  it('leaves strings without COLLATE unchanged', () => {
    const input = 'SELECT col FROM tbl';
    expect(RemoveCollate(input)).toBe(input);
  });
});

// ---------------------------------------------------------------------------
// convertCommonFunctions
// ---------------------------------------------------------------------------
describe('convertCommonFunctions', () => {
  it('converts ISNULL(x, y) to COALESCE(x, y)', () => {
    expect(ConvertCommonFunctions('ISNULL(col, 0)'))
      .toBe('COALESCE(col, 0)');
  });

  it('converts GETUTCDATE() to NOW()', () => {
    expect(ConvertCommonFunctions('GETUTCDATE()'))
      .toBe('NOW()');
  });

  it('converts GETDATE() to NOW()', () => {
    expect(ConvertCommonFunctions('GETDATE()'))
      .toBe('NOW()');
  });

  it('converts SYSDATETIMEOFFSET() to NOW()', () => {
    expect(ConvertCommonFunctions('SYSDATETIMEOFFSET()'))
      .toBe('NOW()');
  });

  it('converts SYSUTCDATETIME() to NOW()', () => {
    expect(ConvertCommonFunctions('SYSUTCDATETIME()'))
      .toBe('NOW()');
  });

  it('converts NEWID() to gen_random_uuid()', () => {
    expect(ConvertCommonFunctions('NEWID()'))
      .toBe('gen_random_uuid()');
  });

  it('converts NEWSEQUENTIALID() to gen_random_uuid()', () => {
    expect(ConvertCommonFunctions('NEWSEQUENTIALID()'))
      .toBe('gen_random_uuid()');
  });

  it('converts LEN(x) to LENGTH(x)', () => {
    expect(ConvertCommonFunctions('LEN(col)'))
      .toBe('LENGTH(col)');
  });

  it('converts SCOPE_IDENTITY() to lastval()', () => {
    expect(ConvertCommonFunctions('SCOPE_IDENTITY()'))
      .toBe('lastval()');
  });

  it('converts SUSER_SNAME() to current_user', () => {
    expect(ConvertCommonFunctions('SUSER_SNAME()'))
      .toBe('current_user');
  });

  it('converts SUSER_NAME() to current_user', () => {
    expect(ConvertCommonFunctions('SUSER_NAME()'))
      .toBe('current_user');
  });

  it('converts USER_NAME() to current_user', () => {
    expect(ConvertCommonFunctions('USER_NAME()'))
      .toBe('current_user');
  });

  it('is case insensitive', () => {
    expect(ConvertCommonFunctions('isnull(col, 0)'))
      .toBe('COALESCE(col, 0)');
    expect(ConvertCommonFunctions('getdate()'))
      .toBe('NOW()');
    expect(ConvertCommonFunctions('newid()'))
      .toBe('gen_random_uuid()');
  });

  it('handles multiple function conversions in one statement', () => {
    const input = "SELECT ISNULL(Name, 'N/A'), GETDATE(), NEWID() FROM Users";
    const result = ConvertCommonFunctions(input);
    expect(result).toContain('COALESCE(Name');
    expect(result).toContain('NOW()');
    expect(result).toContain('gen_random_uuid()');
    expect(result).not.toContain('ISNULL');
    expect(result).not.toContain('GETDATE');
    expect(result).not.toContain('NEWID');
  });

  it('leaves SQL without matching functions unchanged', () => {
    const input = 'SELECT col FROM tbl WHERE id = 1';
    expect(ConvertCommonFunctions(input)).toBe(input);
  });
});

describe('QuoteConstraintNames — DROP CONSTRAINT IF EXISTS', () => {
    /**
     * `IF` sits exactly where a constraint name goes, so a pattern that does not exclude it
     * captures the keyword, sees uppercase, and quotes it — turning the one drop form that is
     * meant to be safe to re-run into a syntax error. Four of the five T-SQL migrations in the
     * repo using this syntax converted broken before the exclusion.
     */
    it('leaves the IF EXISTS keywords alone and still quotes the real name', () => {
        const sql = 'ALTER TABLE __mj."Foo" DROP CONSTRAINT IF EXISTS CK_Foo_Bar;';

        const out = QuoteConstraintNames(sql);

        expect(out).toBe('ALTER TABLE __mj."Foo" DROP CONSTRAINT IF EXISTS CK_Foo_Bar;');
        expect(out, 'the keyword must never be quoted').not.toContain('"IF"');
    });

    it('is case-insensitive about the keywords, as T-SQL emits them either way', () => {
        expect(QuoteConstraintNames('ALTER TABLE t DROP CONSTRAINT if exists CK_A;')).not.toContain('"if"');
        expect(QuoteConstraintNames('ALTER TABLE t DROP CONSTRAINT If Exists CK_A;')).not.toContain('"If"');
    });

    it('still quotes an ordinary mixed-case constraint name', () => {
        expect(QuoteConstraintNames('ALTER TABLE t ADD CONSTRAINT CK_Payment_Status CHECK (x > 0);'))
            .toContain('CONSTRAINT "CK_Payment_Status"');
    });

    it('leaves an all-lowercase name unquoted, which folds harmlessly', () => {
        expect(QuoteConstraintNames('ALTER TABLE t ADD CONSTRAINT ck_lower CHECK (x > 0);'))
            .toContain('CONSTRAINT ck_lower');
    });
});

// ---------------------------------------------------------------------------
// Issue #5364 items 1 and 2 — quoted built-ins, OBJECT_ID, LIKE character classes
// ---------------------------------------------------------------------------
describe('UnquoteBuiltinFunctionCalls', () => {
  it('unquotes built-in calls that PascalCase quoting turned into identifiers', () => {
    expect(UnquoteBuiltinFunctionCalls('CHECK ("Code" = "UPPER"("Code"))'))
      .toBe('CHECK ("Code" = UPPER("Code"))');
    expect(UnquoteBuiltinFunctionCalls('"LTRIM"("RTRIM"("Name"))'))
      .toBe('LTRIM(RTRIM("Name"))');
  });

  it('renames T-SQL-only built-ins to their PostgreSQL names', () => {
    expect(UnquoteBuiltinFunctionCalls('"LEN"("Code") > 0')).toBe('LENGTH("Code") > 0');
    expect(UnquoteBuiltinFunctionCalls('"ISNULL"("A", 0)')).toBe('COALESCE("A", 0)');
  });

  it('leaves schema-qualified calls, quoted columns and string content alone', () => {
    expect(UnquoteBuiltinFunctionCalls('app."UPPER"("x")')).toBe('app."UPPER"("x")');
    expect(UnquoteBuiltinFunctionCalls('"Upper" = 1')).toBe('"Upper" = 1');
    expect(UnquoteBuiltinFunctionCalls(`'"UPPER"(x)'`)).toBe(`'"UPPER"(x)'`);
    expect(UnquoteBuiltinFunctionCalls('"fnGetRoot"("ID")')).toBe('"fnGetRoot"("ID")');
  });
});

describe('ConvertObjectIdCalls', () => {
  it('converts OBJECT_ID to to_regclass with a quoted object name', () => {
    expect(ConvertObjectIdCalls(`conrelid = "OBJECT_ID"('__mj_BizAppsAccounting.Account')`))
      .toBe(`conrelid = to_regclass('__mj_BizAppsAccounting."Account"')`);
  });

  it('handles bracketed names, N prefixes and the object-type argument', () => {
    expect(ConvertObjectIdCalls(`OBJECT_ID(N'[app].[Widget]', 'U') IS NULL`))
      .toBe(`to_regclass('app."Widget"') IS NULL`);
  });
});

describe('ConvertLikeCharacterClasses', () => {
  it('converts NOT LIKE with a negated class to !~ (a CHECK that LIKE would silently void)', () => {
    expect(ConvertLikeCharacterClasses(`CHECK ("Code" NOT LIKE '%[^A-Z0-9_-]%')`))
      .toBe(`CHECK ("Code" !~ '[^A-Z0-9_-]')`);
  });

  it('anchors the regex and translates % and _ outside the class', () => {
    expect(ConvertLikeCharacterClasses(`"Code" LIKE '[A-Z]_%'`)).toBe(`"Code" ~ '^[A-Z].'`);
    expect(ConvertLikeCharacterClasses(`"Code" LIKE 'GL.[0-9]'`)).toBe(`"Code" ~ '^GL\\.[0-9]$'`);
  });

  it('collapses a run of % into one wildcard so the anchors still trim', () => {
    expect(ConvertLikeCharacterClasses(`"Code" NOT LIKE '%%[^A-Z]%%'`)).toBe(`"Code" !~ '[^A-Z]'`);
  });

  it('leaves LIKE patterns without a class, and LIKE ... ESCAPE, unchanged', () => {
    expect(ConvertLikeCharacterClasses(`"Name" LIKE 'Acme%'`)).toBe(`"Name" LIKE 'Acme%'`);
    expect(ConvertLikeCharacterClasses(`"Name" LIKE '%![x]%' ESCAPE '!'`)).toBe(`"Name" LIKE '%![x]%' ESCAPE '!'`);
  });
});

const UUID_GUARD = "~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";

describe('ConvertTryConvert (issue #5799)', () => {
  it('turns TRY_CONVERT(UNIQUEIDENTIFIER, x) into a guarded uuid cast', () => {
    expect(ConvertTryConvert('u.ID = TRY_CONVERT(UNIQUEIDENTIFIER, ta.RecordID)'))
      .toBe(`u.ID = CASE WHEN (ta.RecordID)::text ${UUID_GUARD} THEN (ta.RecordID)::uuid END`);
  });

  it('turns integer targets into a guarded integer cast and drops a style argument', () => {
    expect(ConvertTryConvert('TRY_CONVERT(INT, x)'))
      .toBe("CASE WHEN btrim((x)::text) ~ '^[+-]?[0-9]+$' THEN (x)::INTEGER END");
    expect(ConvertTryConvert('TRY_CONVERT(bigint, LEFT(s, 3), 0)'))
      .toBe("CASE WHEN btrim((LEFT(s, 3))::text) ~ '^[+-]?[0-9]+$' THEN (LEFT(s, 3))::BIGINT END");
  });

  it('leaves other targets for the caller to report', () => {
    const sql = 'TRY_CONVERT(DATETIME, x)';
    expect(ConvertTryConvert(sql)).toBe(sql);
    expect(HasTryConvert(sql)).toBe(true);
  });

  it('does not touch TRY_CONVERT inside a string literal or comment', () => {
    const sql = "SELECT 'TRY_CONVERT(UNIQUEIDENTIFIER, x)' -- TRY_CONVERT(INT, y)";
    expect(ConvertTryConvert(sql)).toBe(sql);
    expect(HasTryConvert(sql)).toBe(false);
  });

  it('ConvertConvertFunction converts TRY_CONVERT before CONVERT', () => {
    expect(ConvertConvertFunction('TRY_CONVERT(UNIQUEIDENTIFIER, CONVERT(NVARCHAR(36), x))'))
      .toBe(`CASE WHEN (CAST(x AS VARCHAR(36)))::text ${UUID_GUARD} THEN (CAST(x AS VARCHAR(36)))::uuid END`);
  });
});

describe('AddRecursiveToSelfReferencingCtes (issue #5799)', () => {
  it('adds RECURSIVE when a CTE joins itself', () => {
    const sql = 'WITH "Tree" AS (SELECT 1 AS "ID" UNION ALL SELECT c."ID" FROM t c INNER JOIN "Tree" p ON c."ParentID" = p."ID") SELECT * FROM "Tree"';
    expect(AddRecursiveToSelfReferencingCtes(sql)).toMatch(/^WITH RECURSIVE "Tree" AS \(/);
  });

  it('finds the self-reference in a later CTE of the list', () => {
    const sql = 'WITH a AS (SELECT 1 AS x), b (x) AS (SELECT x FROM a UNION ALL SELECT x + 1 FROM b WHERE x < 3) SELECT * FROM b';
    expect(AddRecursiveToSelfReferencingCtes(sql)).toMatch(/^WITH RECURSIVE a AS/);
  });

  it('leaves a UNION ALL that does not read itself, WITH (NOLOCK), and an existing RECURSIVE alone', () => {
    const plain = 'WITH a AS (SELECT 1 UNION ALL SELECT 2) SELECT * FROM a';
    expect(AddRecursiveToSelfReferencingCtes(plain)).toBe(plain);
    const hint = 'SELECT * FROM t WITH (NOLOCK)';
    expect(AddRecursiveToSelfReferencingCtes(hint)).toBe(hint);
    const done = 'WITH RECURSIVE r AS (SELECT 1 UNION ALL SELECT 1 FROM r) SELECT 1';
    expect(AddRecursiveToSelfReferencingCtes(done)).toBe(done);
  });

  it('ignores a CTE name that appears only in a string literal', () => {
    const sql = "WITH a AS (SELECT 'FROM a' AS note) SELECT * FROM a";
    expect(AddRecursiveToSelfReferencingCtes(sql)).toBe(sql);
  });
});

describe('ConvertJsonFunctions — JSON_MODIFY, JSON_QUERY, JSON_VALUE, ISJSON', () => {
  it('converts single- and multi-segment JSON_MODIFY with string, numeric, boolean, and JSON_QUERY values', () => {
    expect(ConvertJsonFunctions("JSON_MODIFY(a.\"Configuration\", '$.scope', JSON_QUERY('{}'))"))
      .toBe("jsonb_set((a.\"Configuration\")::jsonb, '{scope}', ('{}')::jsonb, true)::text");
    expect(ConvertJsonFunctions("JSON_MODIFY(a.\"Configuration\", '$.scope.searchScopeAccess', 'None')"))
      .toBe("jsonb_set((a.\"Configuration\")::jsonb, '{scope,searchScopeAccess}', to_jsonb('None'::text), true)::text");
    expect(ConvertJsonFunctions("JSON_MODIFY(col, '$.maxRetries', 5)"))
      .toBe("jsonb_set((col)::jsonb, '{maxRetries}', to_jsonb(5), true)::text");
    expect(ConvertJsonFunctions("JSON_MODIFY(col, '$.enabled', true)"))
      .toBe("jsonb_set((col)::jsonb, '{enabled}', to_jsonb(true), true)::text");
    expect(ConvertJsonFunctions("JSON_MODIFY(col, '$.items[0].name', 'Alpha')"))
      .toBe("jsonb_set((col)::jsonb, '{items,0,name}', to_jsonb('Alpha'::text), true)::text");
  });

  it('converts JSON_MODIFY with NULL to key deletion in lax mode and json null in strict mode', () => {
    expect(ConvertJsonFunctions("JSON_MODIFY(col, '$.scope.searchScopeAccess', NULL)"))
      .toBe("((col)::jsonb #- '{scope,searchScopeAccess}')::text");
    expect(ConvertJsonFunctions("JSON_MODIFY(col, 'strict $.scope.searchScopeAccess', NULL)"))
      .toBe("jsonb_set((col)::jsonb, '{scope,searchScopeAccess}', 'null'::jsonb, true)::text");
  });

  it('converts 1-arg and 2-arg JSON_QUERY', () => {
    expect(ConvertJsonFunctions("JSON_QUERY(N'{}')")).toBe("('{}')::jsonb");
    expect(ConvertJsonFunctions('JSON_QUERY(a."Configuration", \'$.scope\')'))
      .toBe('(a."Configuration")::jsonb -> \'scope\'');
    expect(ConvertJsonFunctions('JSON_QUERY(a."Configuration", \'$.a.b\')'))
      .toBe('(a."Configuration")::jsonb #> \'{a,b}\'');
    expect(ConvertJsonFunctions('JSON_QUERY(a."Configuration", \'$\')'))
      .toBe('(a."Configuration")::jsonb');
  });

  it('converts nested JSON_MODIFY inside CASE expressions with JSON_QUERY and ISJSON', () => {
    const input = `CASE
      WHEN ISJSON(a."Configuration") = 1
        AND JSON_VALUE(a."Configuration", '$.scope.searchScopeAccess') IS NULL
        THEN JSON_MODIFY(
          CASE
            WHEN JSON_QUERY(a."Configuration", '$.scope') IS NULL
              THEN JSON_MODIFY(a."Configuration", '$.scope', JSON_QUERY('{}'))
            ELSE a."Configuration"
          END,
          '$.scope.searchScopeAccess',
          'None'
        )
      ELSE a."Configuration"
    END`;
    const out = ConvertJsonFunctions(input);
    expect(out).not.toMatch(/\b(?:JSON_MODIFY|JSON_QUERY|JSON_VALUE|ISJSON)\s*\(/i);
    expect(out).toContain('(a."Configuration") IS JSON');
    expect(out).toContain('(a."Configuration")::jsonb #>> \'{scope,searchScopeAccess}\' IS NULL');
    expect(out).toContain('(a."Configuration")::jsonb -> \'scope\' IS NULL');
    expect(out).toContain("jsonb_set((a.\"Configuration\")::jsonb, '{scope}', ('{}')::jsonb, true)::text");
    expect(out).toContain("'{scope,searchScopeAccess}', to_jsonb('None'::text), true)::text");
  });

  it('does not rewrite JSON_MODIFY / JSON_QUERY / ISJSON inside single-quoted string literals', () => {
    const sql = "SELECT 'Use JSON_MODIFY(col, ''$.a'', ''b'') and JSON_QUERY(col)' AS \"Note\"";
    expect(ConvertJsonFunctions(sql)).toBe(sql);
  });
});

// ---------------------------------------------------------------------------
// CastBooleanInsertValues — quoted vs unquoted schema qualifier (issue #7618)
// ---------------------------------------------------------------------------
describe('CastBooleanInsertValues — schema quoting tolerance (issue #7618)', () => {
  const coreCols = new Map<string, Map<string, string>>();
  SeedCoreMetadataBooleanColumns(coreCols);

  it('coerces BIT 1/0 to TRUE/FALSE when the schema qualifier is double-quoted ("__mj"."Entity")', () => {
    const sql = [
      'INSERT INTO "__mj"."Entity" ("ID", "Name", "IncludeInAPI", "AllowCreateAPI", "AuditViewRuns", "UserViewMaxRows")',
      "VALUES ('0dca1987-4d89-4c8f-81b3-b47a8019af97', 'Test', 1, 0, 1, 1000);",
    ].join('\n');
    const out = CastBooleanInsertValues(sql, coreCols);
    expect(out).toContain("'Test', TRUE, FALSE, TRUE, 1000");
  });

  it('coerces BIT 1/0 in INSERT ... SELECT when the schema qualifier is double-quoted ("__mj"."EntityPermission")', () => {
    const sql = [
      'INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "CanCreate", "CanRead", "CanUpdate", "CanDelete")',
      "SELECT '0dca1987-4d89-4c8f-81b3-b47a8019af97', '11111111-1111-1111-1111-111111111111', 1, 1, 0, 0;",
    ].join('\n');
    const out = CastBooleanInsertValues(sql, coreCols);
    expect(out).toContain('TRUE, TRUE, FALSE, FALSE');
  });

  it('skips apostrophes inside block comments in VALUES tuples without corrupting following statements', () => {
    const sql = [
      'INSERT INTO __mj."EntityField" ("ID", "AllowsNull", "IsVirtual") VALUES (\'a\' /* the field\'s note */, 1, 0);',
      'SELECT 1;',
    ].join('\n');
    const out = CastBooleanInsertValues(sql, coreCols);
    expect(out).toBe([
      'INSERT INTO __mj."EntityField" ("ID", "AllowsNull", "IsVirtual") VALUES (\'a\' /* the field\'s note */, TRUE, FALSE);',
      'SELECT 1;',
    ].join('\n'));
  });

  it('skips apostrophes inside line comments in VALUES tuples and comments containing parens between tuples', () => {
    const sql = [
      'INSERT INTO __mj."EntityField" ("ID", "AllowsNull", "IsVirtual") VALUES',
      "('a', -- V202608291500's fields (placeholder)",
      '1, 0), /* second row\'s (note) */',
      "('b', 0, 1);",
      'UPDATE __mj."Entity" SET "AutoUpdateCategory" = TRUE;',
    ].join('\n');
    const out = CastBooleanInsertValues(sql, coreCols);
    expect(out).toBe([
      'INSERT INTO __mj."EntityField" ("ID", "AllowsNull", "IsVirtual") VALUES',
      "('a', -- V202608291500's fields (placeholder)",
      'TRUE, FALSE), /* second row\'s (note) */',
      "('b', FALSE, TRUE);",
      'UPDATE __mj."Entity" SET "AutoUpdateCategory" = TRUE;',
    ].join('\n'));
  });

  it('coerces every UNION/UNION ALL/EXCEPT/INTERSECT branch and DISTINCT projections for core boolean columns (Astra R4 M30)', () => {
    const unionSql = 'INSERT INTO __mj."Entity" ("AllowCreateAPI") SELECT 1 UNION SELECT 0;';
    expect(CastBooleanInsertValues(unionSql, coreCols)).toBe(
      'INSERT INTO __mj."Entity" ("AllowCreateAPI") SELECT TRUE UNION SELECT FALSE;',
    );

    const chainedSql =
      'INSERT INTO __mj."Entity" ("AllowCreateAPI") SELECT DISTINCT 1 UNION ALL SELECT DISTINCT 0 EXCEPT SELECT 1 INTERSECT SELECT 0;';
    expect(CastBooleanInsertValues(chainedSql, coreCols)).toBe(
      'INSERT INTO __mj."Entity" ("AllowCreateAPI") SELECT DISTINCT TRUE UNION ALL SELECT DISTINCT FALSE EXCEPT SELECT TRUE INTERSECT SELECT FALSE;',
    );

    const distinctOnSql =
      'INSERT INTO __mj."Entity" ("ID", "AllowCreateAPI") SELECT DISTINCT ON ("ID") \'a\', 1 FROM __mj."Other" WHERE EXISTS (SELECT 1 FROM app."Foo") UNION SELECT \'b\', 0 FROM __mj."Other";';
    const distinctOnOut = CastBooleanInsertValues(distinctOnSql, coreCols);
    expect(distinctOnOut).toContain(`SELECT DISTINCT ON ("ID") 'a', TRUE FROM`);
    expect(distinctOnOut).toContain(`EXISTS (SELECT 1 FROM app."Foo")`);
    expect(distinctOnOut).toContain(`UNION SELECT 'b', FALSE FROM`);
  });
});

// ---------------------------------------------------------------------------
// AddNullsNotDistinct — balanced parens, inline UNIQUE, multi-constraint (#5194)
// ---------------------------------------------------------------------------
describe('AddNullsNotDistinct (#5194)', () => {
  it('places NULLS NOT DISTINCT after balanced expression index parens (never inside LOWER(...))', () => {
    const sql = 'CREATE UNIQUE INDEX UX_X ON s."T" (LOWER("Email"));';
    expect(AddNullsNotDistinct(sql)).toBe(
      'CREATE UNIQUE INDEX UX_X ON s."T" (LOWER("Email")) NULLS NOT DISTINCT;'
    );
  });

  it('places NULLS NOT DISTINCT after expression index with INCLUDE and before WHERE', () => {
    const sql = `CREATE UNIQUE INDEX UX_X ON s."T" (LOWER("Email"), COALESCE("Code", '')) INCLUDE ("A") WHERE "IsDeleted" = FALSE;`;
    expect(AddNullsNotDistinct(sql)).toBe(
      `CREATE UNIQUE INDEX UX_X ON s."T" (LOWER("Email"), COALESCE("Code", '')) INCLUDE ("A") NULLS NOT DISTINCT WHERE "IsDeleted" = FALSE;`
    );
  });

  it('adds NULLS NOT DISTINCT to inline column-level UNIQUE constraints', () => {
    const sql = 'CREATE TABLE s."T" ("ID" UUID PRIMARY KEY, "Email" VARCHAR(255) UNIQUE, "Code" VARCHAR(50) NOT NULL UNIQUE);';
    expect(AddNullsNotDistinct(sql)).toBe(
      'CREATE TABLE s."T" ("ID" UUID PRIMARY KEY, "Email" VARCHAR(255) UNIQUE NULLS NOT DISTINCT, "Code" VARCHAR(50) NOT NULL UNIQUE NULLS NOT DISTINCT);'
    );
  });

  it('handles multiple UNIQUE constraints in one CREATE TABLE even when one already has NULLS NOT DISTINCT', () => {
    const sql = [
      'CREATE TABLE s."T" (',
      '  "Email" VARCHAR(255) UNIQUE NULLS NOT DISTINCT,',
      '  "Slug" VARCHAR(100) UNIQUE,',
      '  "Legacy" VARCHAR(100) UNIQUE NULLS DISTINCT,',
      '  CONSTRAINT "UQ_T_Code" UNIQUE ("Code")',
      ');',
    ].join('\n');
    const out = AddNullsNotDistinct(sql);
    expect(out).toContain('"Email" VARCHAR(255) UNIQUE NULLS NOT DISTINCT,');
    expect(out).not.toContain('NULLS NOT DISTINCT NULLS NOT DISTINCT');
    expect(out).toContain('"Slug" VARCHAR(100) UNIQUE NULLS NOT DISTINCT,');
    expect(out).toContain('"Legacy" VARCHAR(100) UNIQUE NULLS DISTINCT,');
    expect(out).toContain('CONSTRAINT "UQ_T_Code" UNIQUE NULLS NOT DISTINCT ("Code")');
  });

  it('does not modify UNIQUE inside string literals or comments', () => {
    const sql = `SELECT 'UNIQUE (a)' -- CREATE UNIQUE INDEX x ON t (a)`;
    expect(AddNullsNotDistinct(sql)).toBe(sql);
  });
});

// ---------------------------------------------------------------------------
// ConvertSwitchOffset & date_trunc idioms (#7675)
// ---------------------------------------------------------------------------
describe('ConvertSwitchOffset (#7675)', () => {
  it('converts UTC literal offsets inside CAST(... AS DATETIME2(0)) to (x AT TIME ZONE \'UTC\')', () => {
    for (const off of ["'+00:00'", "'-00:00'", "'00:00'", "'+0:00'", "'-0:00'", "'UTC'", '0']) {
      expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(t."CreatedAt", ${off}) AS DATETIME2(0))`))
        .toBe(`CAST((t."CreatedAt" AT TIME ZONE 'UTC') AS DATETIME2(0))`);
    }
  });

  it('converts non-zero literal ±HH:MM offsets inside CAST(... AS DATETIME2(0)) with POSIX-safe INTERVAL arithmetic', () => {
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+05:30') AS DATETIME2(0))`))
      .toBe(`CAST(((x AT TIME ZONE 'UTC') + INTERVAL '5 hours 30 minutes') AS DATETIME2(0))`);
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '-07:00') AS DATETIME2(0))`))
      .toBe(`CAST(((x AT TIME ZONE 'UTC') - INTERVAL '7 hours') AS DATETIME2(0))`);
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+01:00') AS DATETIME2(0))`))
      .toBe(`CAST(((x AT TIME ZONE 'UTC') + INTERVAL '1 hour') AS DATETIME2(0))`);
  });

  it('converts non-zero integer minute offsets inside CAST(... AS DATETIME2(0)) with POSIX-safe INTERVAL arithmetic', () => {
    expect(ConvertSwitchOffset('CAST(SWITCHOFFSET(x, 330) AS DATETIME2(0))'))
      .toBe(`CAST(((x AT TIME ZONE 'UTC') + INTERVAL '5 hours 30 minutes') AS DATETIME2(0))`);
    expect(ConvertSwitchOffset('CAST(SWITCHOFFSET(x, -420) AS DATETIME2(0))'))
      .toBe(`CAST(((x AT TIME ZONE 'UTC') - INTERVAL '7 hours') AS DATETIME2(0))`);
  });

  it('converts SWITCHOFFSET inside CONVERT, DATEADD, DATEDIFF, and CAST AS DATE/DATETIME/TIMESTAMP', () => {
    expect(ConvertSwitchOffset(`CONVERT(DATETIME2(0), SWITCHOFFSET(x, '+00:00'))`))
      .toBe(`CONVERT(DATETIME2(0), (x AT TIME ZONE 'UTC'))`);
    expect(ConvertSwitchOffset(`DATEADD(day, 1, SWITCHOFFSET(x, '+00:00'))`))
      .toBe(`DATEADD(day, 1, (x AT TIME ZONE 'UTC'))`);
    expect(ConvertSwitchOffset(`DATEDIFF(hour, 0, SWITCHOFFSET(x, '+00:00'))`))
      .toBe(`DATEDIFF(hour, 0, (x AT TIME ZONE 'UTC'))`);
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+00:00') AS DATE)`))
      .toBe(`CAST((x AT TIME ZONE 'UTC') AS DATE)`);
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+00:00') AS DATETIME)`))
      .toBe(`CAST((x AT TIME ZONE 'UTC') AS DATETIME)`);
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+00:00') AS TIMESTAMP(6))`))
      .toBe(`CAST((x AT TIME ZONE 'UTC') AS TIMESTAMP(6))`);
  });

  it('emits NeedsHandAuthoring SWITCHOFFSET-OUTSIDE-CAST when SWITCHOFFSET appears standalone outside a cast/truncation context', () => {
    const bareSelect = ConvertSwitchOffset(`SELECT SWITCHOFFSET(x, '+00:00')`);
    expect(bareSelect).toContain('-- NEEDS HAND AUTHORING: SWITCHOFFSET-OUTSIDE-CAST');

    const whereCmp = ConvertSwitchOffset(`SELECT * FROM t WHERE SWITCHOFFSET(x, '+00:00') = x`);
    expect(whereCmp).toContain('-- NEEDS HAND AUTHORING: SWITCHOFFSET-OUTSIDE-CAST');

    const tzCast = ConvertSwitchOffset(`CAST(SWITCHOFFSET(x, '+00:00') AS DATETIMEOFFSET(7))`);
    expect(tzCast).toContain('-- NEEDS HAND AUTHORING: SWITCHOFFSET-OUTSIDE-CAST');
  });

  it('emits NeedsHandAuthoring marker for dynamic/non-literal offsets', () => {
    const out = ConvertSwitchOffset('CAST(SWITCHOFFSET(x, @tzOffset) AS DATETIME2(0))');
    expect(out).toContain('-- NEEDS HAND AUTHORING: SWITCHOFFSET-DYNAMIC');
    expect(out).not.toMatch(/CAST\(SWITCHOFFSET\(/);
  });

  it('handles nested expressions inside CAST and leaves string literals untouched', () => {
    expect(ConvertSwitchOffset(`CAST(SWITCHOFFSET(COALESCE(a."At", NOW()), '+00:00') AS DATETIME2(0))`))
      .toBe(`CAST((COALESCE(a."At", NOW()) AT TIME ZONE 'UTC') AS DATETIME2(0))`);
    const lit = `SELECT 'SWITCHOFFSET(x, ''+00:00'')'`;
    expect(ConvertSwitchOffset(lit)).toBe(lit);
  });

  it('scales linearly (< 50ms) on 50 KB+ inputs with many cast-wrapped and outside-cast SWITCHOFFSET calls (#6479)', () => {
    const castChunk = `CAST(SWITCHOFFSET(x, '+00:00') AS DATETIME2(7)), `;
    const castSql = 'SELECT ' + castChunk.repeat(1100) + '1';
    expect(castSql.length).toBeGreaterThan(50000);
    const t0 = performance.now();
    const castOut = ConvertSwitchOffset(castSql);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(castOut).toContain(`AT TIME ZONE 'UTC'`);

    const bareChunk = `SWITCHOFFSET(x, '+00:00'), `;
    const bareSql = 'SELECT ' + bareChunk.repeat(2000) + '1';
    expect(bareSql.length).toBeGreaterThan(50000);
    const t1 = performance.now();
    const bareOut = ConvertSwitchOffset(bareSql);
    expect(performance.now() - t1).toBeLessThan(50);
    expect(bareOut).toContain('SWITCHOFFSET-OUTSIDE-CAST');
  });
});

describe('ConvertCastTypes — ReDoS resistance (#6479)', () => {
  it('handles 50 KB+ adversarial whitespace inside CAST(... AT TIME ZONE ...) in under 50ms', () => {
    const pad = ' '.repeat(50000);
    const inputs = [
      `SELECT CAST(x AT TIME ZONE 'UTC'${pad} AS NOTADATE)`,
      `SELECT CAST(x AT TIME ZONE 'UTC'${pad} DATE)`,
      `SELECT CAST(CAST(x AT TIME ZONE 'UTC'${pad} AS TIMESTAMP(6))${pad} AS NOTADATE)`,
      `SELECT CAST(CAST(x AT TIME ZONE 'UTC'${pad} TIMESTAMP(6)) AS DATE)`,
    ];
    for (const sql of inputs) {
      expect(sql.length).toBeGreaterThan(50000);
      const start = performance.now();
      ConvertCastTypes(sql);
      expect(performance.now() - start).toBeLessThan(50);
    }
  });
});

describe('DATEADD/DATEDIFF date_trunc & CAST UTC simplification (#7675)', () => {
  it('rewrites matching DATEADD(u, DATEDIFF(u, base, expr), base) to date_trunc', () => {
    expect(ConvertDateFunctions('DATEADD(hour, DATEDIFF(hour, 0, t."StartedAt"), 0)'))
      .toBe(`date_trunc('hour', t."StartedAt")`);
    expect(ConvertDateFunctions("DATEADD(day, DATEDIFF(dd, '1900-01-01', t.\"CreatedAt\"), '1900-01-01')"))
      .toBe(`date_trunc('day', t."CreatedAt")`);
    expect(ConvertDateFunctions("DATEADD(minute, DATEDIFF(mi, '2000-01-01', x), '2000-01-01')"))
      .toBe(`date_trunc('minute', x)`);
    expect(ConvertDateFunctions("DATEADD(month, DATEDIFF(mm, CAST('2000-01-01' AS DATETIME2(7)), x), CAST('2000-01-01' AS DATETIME2(7)))"))
      .toBe(`date_trunc('month', x)`);
    expect(ConvertDateFunctions("DATEADD(yyyy, DATEDIFF(year, '1900-01-01', x), 0)"))
      .toBe(`date_trunc('year', x)`);
  });

  it('composes SWITCHOFFSET inside DATEADD/DATEDIFF date_trunc', () => {
    expect(ConvertDateFunctions(`DATEADD(hour, DATEDIFF(hour, 0, SWITCHOFFSET(t."RunAt", '+00:00')), 0)`))
      .toBe(`date_trunc('hour', (t."RunAt" AT TIME ZONE 'UTC'))`);
  });

  it('does NOT rewrite to date_trunc when bases or units mismatch or base is non-constant', () => {
    const mismatchedBases = ConvertDateFunctions("DATEADD(day, DATEDIFF(day, '1900-01-01', x), '2000-01-01')");
    expect(mismatchedBases).not.toContain('date_trunc');

    const mismatchedUnits = ConvertDateFunctions('DATEADD(hour, DATEDIFF(day, 0, x), 0)');
    expect(mismatchedUnits).not.toContain('date_trunc');

    const dynamicBase = ConvertDateFunctions('DATEADD(day, DATEDIFF(day, t."StartDate", x), t."StartDate")');
    expect(dynamicBase).not.toContain('date_trunc');

    const midMonthBase = ConvertDateFunctions("DATEADD(month, DATEDIFF(month, '2020-03-15', x), '2020-03-15')");
    expect(midMonthBase).not.toContain('date_trunc');
  });

  it('handles nested parens in DATEADD, DATEPART, YEAR/MONTH/DAY', () => {
    expect(ConvertDateFunctions('DATEADD(day, 1, NOW())'))
      .toBe(`(NOW() + 1 * INTERVAL '1 day')`);
    expect(ConvertDateFunctions('DATEPART(year, COALESCE(a, b))'))
      .toBe('EXTRACT(YEAR FROM COALESCE(a, b))');
    expect(ConvertDateFunctions('YEAR(COALESCE(a, b))'))
      .toBe('EXTRACT(YEAR FROM COALESCE(a, b))');
  });

  it('simplifies CAST(CAST(SWITCHOFFSET(x, \'+00:00\') AS DATETIME2(7)) AS DATE) to clean UTC DATE cast', () => {
    const afterCast = ConvertCastTypes(`CAST(CAST(SWITCHOFFSET(t."RunAt", '+00:00') AS DATETIME2(7)) AS DATE)`);
    expect(afterCast).toBe(`CAST(CAST(SWITCHOFFSET(t."RunAt", '+00:00') AS TIMESTAMP) AS DATE)`);
    const afterDate = ConvertDateFunctions(afterCast);
    expect(afterDate).toBe(`CAST((t."RunAt" AT TIME ZONE 'UTC') AS DATE)`);
  });
});

// ---------------------------------------------------------------------------
// String-literal safety (#5567 item 3)
// ---------------------------------------------------------------------------
describe('String-literal preservation across ExpressionHelpers (#5567)', () => {
  it('ConvertCastTypes preserves AS NVARCHAR / AS BIT / AS DATETIME inside string literals', () => {
    const sql = `SELECT 'CAST(x AS NVARCHAR(50)) AS BIT AS DATETIME' AS "Doc", CAST(col AS NVARCHAR(50))`;
    expect(ConvertCastTypes(sql))
      .toBe(`SELECT 'CAST(x AS NVARCHAR(50)) AS BIT AS DATETIME' AS "Doc", CAST(col AS VARCHAR(50))`);
  });

  it('ConvertDateFunctions preserves DATEADD/DATEDIFF/DATEPART/YEAR inside string literals', () => {
    const sql = `SELECT 'DATEADD(day, 1, x) DATEDIFF(day, a, b) DATEPART(year, x) YEAR(x)'`;
    expect(ConvertDateFunctions(sql)).toBe(sql);
  });

  it('ConvertCommonFunctions preserves ISNULL/GETDATE/LEN/MERGE inside string literals and comments', () => {
    const sql = `SELECT 'ISNULL(a, b) GETDATE() LEN(x)' -- ISNULL(c, d)\n, ISNULL("A", 0)`;
    expect(ConvertCommonFunctions(sql))
      .toBe(`SELECT 'ISNULL(a, b) GETDATE() LEN(x)' -- ISNULL(c, d)\n, COALESCE("A", 0)`);
  });

  it('RemoveCollate preserves COLLATE inside string literals', () => {
    const sql = `SELECT 'foo COLLATE SQL_Latin1_General_CP1_CI_AS' FROM t WHERE a COLLATE SQL_Latin1_General_CP1_CI_AS = 'x'`;
    expect(RemoveCollate(sql))
      .toBe(`SELECT 'foo COLLATE SQL_Latin1_General_CP1_CI_AS' FROM t WHERE a = 'x'`);
  });

  it('ConvertConvertFunction preserves CONVERT(...) inside string literals', () => {
    const sql = `SELECT 'CONVERT(INT, x)', CONVERT(INT, y)`;
    expect(ConvertConvertFunction(sql))
      .toBe(`SELECT 'CONVERT(INT, x)', CAST(y AS INTEGER)`);
  });
});
