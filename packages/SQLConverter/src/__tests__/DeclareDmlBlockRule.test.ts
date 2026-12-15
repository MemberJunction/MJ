import { describe, it, expect } from 'vitest';
import { DeclareDmlBlockRule } from '../rules/DeclareDmlBlockRule.js';
import { CreateConversionContext, GAP_MARKER_NEEDS_HAND_AUTHORING } from '../rules/types.js';

const rule = new DeclareDmlBlockRule();
const context = CreateConversionContext('tsql', 'postgres');

function convert(sql: string): string {
  return rule.PostProcess!(sql, sql, context);
}

describe('DeclareDmlBlockRule', () => {
  describe('metadata', () => {
    it('should have correct name, priority, and applies-to', () => {
      expect(rule.Name).toBe('DeclareDmlBlockRule');
      expect(rule.Priority).toBe(53);
      expect(rule.AppliesTo).toEqual(['DECLARE_DML_BLOCK']);
      expect(rule.BypassSqlglot).toBe(true);
    });
  });

  describe('table variables and delete-joins', () => {
    it('should convert a DECLARE @x TABLE variable to a transaction-scoped temp table', () => {
      // PL/pgSQL has no table-variable type; the old output was `v_Consumers TABLE;`,
      // which fails with `syntax error at or near "v_Consumers"`.
      const sql = `DECLARE @Consumers TABLE (EntityID uniqueidentifier PRIMARY KEY);
INSERT INTO @Consumers (EntityID) VALUES ('3E248F34-2837-EF11-86D4-6045BDEE16E6');`;
      const result = convert(sql);
      expect(result).toMatch(/CREATE TEMP TABLE v_Consumers \([\s\S]*?\) ON COMMIT DROP;/);
      expect(result).not.toMatch(/v_Consumers\s+TABLE\s*;/);
      // TEMP/COMMIT are keywords here, not identifiers
      expect(result).not.toContain('"TEMP"');
      expect(result).not.toContain('"COMMIT"');
      // the body still references the same name
      expect(result).toContain('INSERT INTO v_Consumers');
    });

    it('should convert DELETE alias FROM ... JOIN to PG DELETE ... USING', () => {
      const sql = `DECLARE @Consumers TABLE (EntityID uniqueidentifier PRIMARY KEY);
DELETE ef
FROM [__mj].[EntityField] ef
JOIN @Consumers c ON c.EntityID = ef.[EntityID]
WHERE ef.[Name] = 'EntityAction';`;
      const result = convert(sql);
      expect(result).toMatch(/DELETE FROM __mj\."EntityField" ef/);
      expect(result).toMatch(/USING v_Consumers c/);
      expect(result).not.toMatch(/DELETE\s+ef\s*\n?\s*FROM/);
      expect(result).not.toContain('"USING"');
    });

    it('should leave a plain DELETE FROM untouched', () => {
      const sql = `DECLARE @x INT;
DELETE FROM [__mj].[EntityField] WHERE [Name] = 'X';`;
      const result = convert(sql);
      expect(result).toContain('DELETE FROM __mj."EntityField"');
      expect(result).not.toContain('USING');
    });
  });

  describe('DECLARE section placement', () => {
    it('should keep declarations in the DECLARE section when a blank line precedes DECLARE', () => {
      // The indent capture used to swallow the preceding newline, emitting a blank line
      // between DECLARE and its declarations; wrapInDoBlock read that blank line as the
      // end of the section and put the declaration in the body, where PG rejects it with
      // `syntax error at or near "v_AppID"`.
      const sql = `/* a leading block comment
   second line */

DECLARE @AppID UNIQUEIDENTIFIER = 'A715122C-F912-4BF5-B4BB-9B94DFDD2A9E';

DELETE FROM [__mj].[Application] WHERE [ID] = @AppID;`;
      const result = convert(sql);
      expect(result).toMatch(/DO \$mj\$\s*\nDECLARE\n\s+v_AppID UUID := 'A715122C-F912-4BF5-B4BB-9B94DFDD2A9E';\s*\nBEGIN/);
      // the declaration must NOT appear after BEGIN
      const afterBegin = result.slice(result.indexOf('BEGIN'));
      expect(afterBegin).not.toMatch(/v_AppID\s+UUID/);
    });
  });

  describe('IF / ELSE blocks', () => {
    it('should convert END ELSE BEGIN to a bare ELSE', () => {
      // Left verbatim, PG reports `syntax error at or near "ELSE"`.
      const sql = `DECLARE @AppID UNIQUEIDENTIFIER = 'A715122C-F912-4BF5-B4BB-9B94DFDD2A9E';
IF EXISTS (SELECT 1 FROM [__mj].[Application] WHERE [ID] = @AppID)
BEGIN
    DELETE FROM [__mj].[Application] WHERE [ID] = @AppID;
END
ELSE
BEGIN
    PRINT 'nothing to retire';
END`;
      const result = convert(sql);
      expect(result).toMatch(/\bELSE\b/);
      expect(result).not.toMatch(/END\s+ELSE/i);
      expect(result).not.toMatch(/ELSE\s+BEGIN/i);
      expect(result).toMatch(/END IF;/);
    });
  });

  describe('sys.default_constraints simplification', () => {
    it('should replace sys.default_constraints + ADD DEFAULT FOR with ALTER COLUMN SET DEFAULT', () => {
      const sql = `DECLARE @constraintName NVARCHAR(256);
SELECT @constraintName = dc.name
FROM sys.default_constraints dc
JOIN sys.columns c ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
WHERE dc.parent_object_id = OBJECT_ID('\${flyway:defaultSchema}.EntityDocument')
  AND c.name = 'PotentialMatchThreshold';

IF @constraintName IS NOT NULL
    EXEC('ALTER TABLE \${flyway:defaultSchema}.EntityDocument DROP CONSTRAINT ' + @constraintName);

ALTER TABLE \${flyway:defaultSchema}.EntityDocument
    ADD DEFAULT 0.7 FOR PotentialMatchThreshold;`;

      const result = convert(sql);

      // Should produce a direct ALTER COLUMN SET DEFAULT
      expect(result).toContain('SET DEFAULT 0.7');
      expect(result).toContain('"PotentialMatchThreshold"');
      // Should NOT contain sys.default_constraints (SQL Server-only)
      expect(result).not.toContain('sys.default_constraints');
      // Should NOT contain OBJECT_ID (SQL Server function)
      expect(result).not.toContain('OBJECT_ID');
      // Should NOT be wrapped in a DO block (the whole block is simplified away)
      expect(result).not.toContain('DO $$');
      expect(result).not.toContain('DO $mj$');
    });

    it('should handle multiple ADD DEFAULT FOR in a single block', () => {
      const sql = `DECLARE @c1 NVARCHAR(256);
DECLARE @c2 NVARCHAR(256);

SELECT @c1 = dc.name FROM sys.default_constraints dc
JOIN sys.columns c ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
WHERE dc.parent_object_id = OBJECT_ID('\${flyway:defaultSchema}.Foo') AND c.name = 'ColA';

IF @c1 IS NOT NULL
    EXEC('ALTER TABLE \${flyway:defaultSchema}.Foo DROP CONSTRAINT ' + @c1);

ALTER TABLE \${flyway:defaultSchema}.Foo ADD DEFAULT 42 FOR ColA;

SELECT @c2 = dc.name FROM sys.default_constraints dc
JOIN sys.columns c ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
WHERE dc.parent_object_id = OBJECT_ID('\${flyway:defaultSchema}.Foo') AND c.name = 'ColB';

IF @c2 IS NOT NULL
    EXEC('ALTER TABLE \${flyway:defaultSchema}.Foo DROP CONSTRAINT ' + @c2);

ALTER TABLE \${flyway:defaultSchema}.Foo ADD DEFAULT 'hello' FOR ColB;`;

      const result = convert(sql);

      expect(result).toContain('SET DEFAULT 42');
      expect(result).toContain("SET DEFAULT 'hello'");
      expect(result).not.toContain('sys.default_constraints');
    });

    it('should preserve UPDATE statements following the default change', () => {
      const sql = `DECLARE @c NVARCHAR(256);

SELECT @c = dc.name FROM sys.default_constraints dc
JOIN sys.columns c ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
WHERE dc.parent_object_id = OBJECT_ID('\${flyway:defaultSchema}.Foo') AND c.name = 'Threshold';

IF @c IS NOT NULL
    EXEC('ALTER TABLE \${flyway:defaultSchema}.Foo DROP CONSTRAINT ' + @c);

ALTER TABLE \${flyway:defaultSchema}.Foo ADD DEFAULT 0.7 FOR Threshold;

UPDATE \${flyway:defaultSchema}.Foo SET Threshold = 0.7 WHERE Threshold = 1.0;`;

      const result = convert(sql);

      expect(result).toContain('SET DEFAULT 0.7');
      expect(result).toContain('UPDATE');
      expect(result).toContain('0.7');
    });

    it('should NOT trigger simplification when block does not reference sys.default_constraints', () => {
      const sql = `DECLARE @v INT;
SET @v = 42;
UPDATE [__mj].[Foo] SET [Bar] = @v WHERE [Baz] = 1;`;

      const result = convert(sql);

      // Should go through normal DO-block conversion. Tagged `$mj$` delimiter
      // (not bare `$$`) so embedded user data containing literal `$$` doesn't
      // prematurely terminate the dollar-quote.
      expect(result).toContain('DO $mj$');
      expect(result).toContain('v_v');
    });
  });

  describe('dynamic CHECK constraint lookup → pg_constraint', () => {
    it('Form A: COL_NAME filter → pg_constraint + pg_attribute', () => {
      const sql = `DECLARE @ConstraintName NVARCHAR(200);
SELECT @ConstraintName = name
FROM sys.check_constraints
WHERE parent_object_id = OBJECT_ID('[__mj].[AIAgentRunStep]')
  AND COL_NAME(parent_object_id, parent_column_id) = 'StepType';

IF @ConstraintName IS NOT NULL
BEGIN
    EXEC('ALTER TABLE [__mj].[AIAgentRunStep] DROP CONSTRAINT ' + @ConstraintName);
END`;
      const result = convert(sql);
      expect(result).toContain('FROM pg_constraint con');
      expect(result).toContain('any(con.conkey)'); // lowercase — must NOT be quoted to "ANY"(...)
      expect(result).not.toMatch(/"ANY"\s*\(/);
      expect(result).toContain('a.attname = \'StepType\'');
      expect(result).toContain("con.conrelid = to_regclass('__mj.\"AIAgentRunStep\"')");
      expect(result).toContain("con.contype = 'c'");
      expect(result).toContain('INTO v_ConstraintName');
      // No untranslated SQL Server catalog references remain
      expect(result).not.toMatch(/sys\.check_constraints/i);
      expect(result).not.toMatch(/\bCOL_NAME\b/i);
      expect(result).not.toMatch(/\bOBJECT_ID\b/i);
    });

    it('Form B: aliased JOIN sys.columns → pg_constraint + pg_attribute', () => {
      const sql = `DECLARE @NoteStatusConstraint NVARCHAR(200);
SELECT @NoteStatusConstraint = cc.name
FROM sys.check_constraints cc
JOIN sys.columns c ON cc.parent_object_id = c.object_id AND cc.parent_column_id = c.column_id
WHERE c.name = 'Status'
  AND cc.parent_object_id = OBJECT_ID('__mj.AIAgentNote');

IF @NoteStatusConstraint IS NOT NULL
    EXEC('ALTER TABLE __mj.AIAgentNote DROP CONSTRAINT [' + @NoteStatusConstraint + ']');`;
      const result = convert(sql);
      expect(result).toContain('FROM pg_constraint con');
      expect(result).toContain('a.attname = \'Status\'');
      expect(result).toContain("con.conrelid = to_regclass('__mj.\"AIAgentNote\"')");
      expect(result).toContain("con.contype = 'c'");
      expect(result).toContain('INTO v_NoteStatusConstraint');
      expect(result).not.toMatch(/sys\.check_constraints/i);
      expect(result).not.toMatch(/sys\.columns/i);
      expect(result).not.toMatch(/\bOBJECT_ID\b/i);
    });

    it('full drop-and-log block: PRINT, bracketed dynamic SQL, and trailing END all convert', () => {
      // Mirrors the v5.48.x Agent_Conversation_Compaction StepType CHECK widening block
      const sql = `DECLARE @ConstraintName NVARCHAR(200);
SELECT @ConstraintName = name
FROM sys.check_constraints
WHERE parent_object_id = OBJECT_ID('[__mj].[AIAgentRunStep]')
  AND COL_NAME(parent_object_id, parent_column_id) = 'StepType';

IF @ConstraintName IS NOT NULL
BEGIN
    EXEC('ALTER TABLE [__mj].[AIAgentRunStep] DROP CONSTRAINT ' + @ConstraintName);
    PRINT 'Dropped existing StepType check constraint: ' + @ConstraintName;
END`;
      const result = convert(sql);
      // PRINT converts to RAISE NOTICE with + → || concatenation
      expect(result).toContain("RAISE NOTICE '%', 'Dropped existing StepType check constraint: ' || v_ConstraintName;");
      expect(result).not.toMatch(/"?PRINT"?/);
      // Bracketed identifiers inside the dynamic-SQL string literal are converted
      expect(result).toContain(`EXECUTE format('ALTER TABLE __mj."AIAgentRunStep" DROP CONSTRAINT %I', v_ConstraintName)`);
      expect(result).not.toMatch(/\[__mj\]/);
      // The IF block's closing END becomes END IF even at end-of-batch
      expect(result).toMatch(/END IF;/);
      // The whole thing is a valid DO block
      expect(result).toMatch(/^DO \$mj\$/m);
      expect(result).toMatch(/END \$mj\$;/);
    });

    it('converts SELECT TOP inside a scalar-subquery DECLARE initializer into a BEGIN assignment on one line', () => {
      // Scalar-subquery initializers declare the variable in DECLARE and assign it in BEGIN
      // so execution order matches T-SQL, while `SELECT TOP 1` converts to `LIMIT 1` folded onto one line.
      const sql = `DECLARE @PersonID UNIQUEIDENTIFIER = (SELECT TOP 1 [ID] FROM [__mj].[Person]);
INSERT INTO [__mj].[Log] ([ID], [PersonID]) VALUES (NEWID(), @PersonID);`;
      const result = convert(sql);
      const declareSection = result.slice(result.indexOf('DECLARE'), result.indexOf('BEGIN'));
      const beginSection = result.slice(result.indexOf('BEGIN'));
      expect(declareSection).toContain('v_PersonID UUID;');
      expect(declareSection).not.toContain('SELECT');
      expect(beginSection).toContain('v_PersonID := (SELECT "ID" FROM __mj."Person" LIMIT 1);');
      expect(result).not.toContain('TOP 1');
      // The assignment stays a single line inside the BEGIN section.
      expect(result).not.toMatch(/^\s*LIMIT 1/m);
    });
  });
});

// Regression: V202611161547 — an apostrophe inside a block comment (`A guest's session`) opened a
// phantom string in the rule's private segmenter, inverting every code/string segment after it, so
// the MERGE's @var references were never renamed and later became `@"Var"`.
describe('DeclareDmlBlockRule — comments with apostrophes', () => {
  it('renames @vars after a block comment that contains an apostrophe', () => {
    const sql = `/* A guest's session Conversation carries the scope. */
DECLARE @FilterID UNIQUEIDENTIFIER = 'E5EEC668-2A81-46C2-AB14-D878B8E9A8CC';
MERGE [__mj].[RowLevelSecurityFilter] AS tgt
USING (VALUES (@FilterID, N'Name', N'It''s a description')) AS src (ID, Name, Description)
ON tgt.ID = src.ID
WHEN NOT MATCHED THEN INSERT (ID, Name, Description) VALUES (src.ID, src.Name, src.Description);`;
    const result = convert(sql);
    expect(result).toContain('(v_FilterID,');
    expect(result).not.toContain('@');
    // The comment and the string literal are left as written.
    expect(result).toContain("A guest's session");
    expect(result).toContain("'It''s a description'");
  });

  it('does not rename an @word inside a line comment', () => {
    const sql = `DECLARE @X INT = 1;
-- see @Y for details
UPDATE [__mj].[T] SET [A] = @X;`;
    const result = convert(sql);
    expect(result).toContain('-- see @Y for details');
    expect(result).toContain('v_X');
  });
});

describe('DeclareDmlBlockRule — type names inside string literals (#5567 item 3)', () => {
  it('leaves SQL Server type names inside string literals byte-for-byte unchanged', () => {
    const sql = `DECLARE @TypeA NVARCHAR(50) = 'nvarchar', @TypeB UNIQUEIDENTIFIER = '11111111-1111-1111-1111-111111111111';
INSERT INTO [__mj].[EntityField] ([ID], [Type], [Note])
VALUES (@TypeB, 'nvarchar(max)', 'bit uniqueidentifier datetime nvarchar');`;
    const result = convert(sql);
    // Code types convert
    expect(result).toContain('v_TypeA VARCHAR(50)');
    expect(result).toContain('v_TypeB UUID');
    // String literals stay untouched
    expect(result).toContain("'nvarchar'");
    expect(result).toContain("'nvarchar(max)'");
    expect(result).toContain("'bit uniqueidentifier datetime nvarchar'");
  });
});

describe('DeclareDmlBlockRule — inline DECLARE without semicolon & bare IF statements (#5567 item 5)', () => {
  it('converts DECLARE @X = val without trailing semicolon and same-line bare IF INSERT', () => {
    const sql = `DECLARE @Name NVARCHAR(100) = 'Default'
IF NOT EXISTS (SELECT 1 FROM [__mj].[Widget] WHERE [Name] = @Name) INSERT INTO [__mj].[Widget] ([Name]) VALUES (@Name);`;
    const result = convert(sql);
    expect(result).toContain("v_Name VARCHAR(100) := 'Default';");
    expect(result).toMatch(/IF NOT EXISTS \(SELECT 1 FROM __mj\."Widget" WHERE "Name" = v_Name\) THEN/);
    expect(result).toContain('INSERT INTO __mj."Widget" ("Name") VALUES (v_Name);');
    expect(result).toContain('END IF;');
  });

  it('converts next-line unindented bare IF INSERT and multi-variable DECLARE without semicolons', () => {
    const sql = `DECLARE @ID UNIQUEIDENTIFIER = '11111111-1111-1111-1111-111111111111',
        @Label NVARCHAR(100) = 'Alpha'
IF NOT EXISTS (
    SELECT 1 FROM [__mj].[Widget]
    WHERE [ID] = @ID
)
INSERT INTO [__mj].[Widget] ([ID], [Name])
VALUES (@ID, @Label)
IF NOT EXISTS (SELECT 1 FROM [__mj].[Widget] WHERE [Name] = 'Beta')
UPDATE [__mj].[Widget] SET [Name] = 'Beta' WHERE [ID] = @ID`;
    const result = convert(sql);
    expect(result).toContain("v_ID UUID := '11111111-1111-1111-1111-111111111111';");
    expect(result).toContain("v_Label VARCHAR(100) := 'Alpha';");
    expect(result).not.toMatch(/Could not parse/i);
    // Both bare IFs converted to IF ... THEN ... ; END IF;
    expect((result.match(/\bEND IF;/g) ?? []).length).toBe(2);
    expect(result).toContain('VALUES (v_ID, v_Label);');
    expect(result).toContain("SET \"Name\" = 'Beta' WHERE \"ID\" = v_ID;");
  });

  it('folds mixed-case Open App schema literals in Entity INSERTs while preserving __mj_UDT (#5567 item 6)', () => {
    const sql = `DECLARE @ID UNIQUEIDENTIFIER = '11111111-1111-1111-1111-111111111111';
INSERT INTO [__mj].[Entity] ([ID], [Name], [SchemaName]) VALUES (@ID, 'Common: People', '__mj_BizAppsCommon');
INSERT INTO [__mj].[Entity] ([ID], [Name], [SchemaName]) VALUES (@ID, 'UDT: Custom', '__mj_UDT');`;
    const result = convert(sql);
    expect(result).toContain("'__mj_bizappscommon'");
    expect(result).toContain("'__mj_UDT'");
  });

  it('handles ADD CONSTRAINT DF_... DEFAULT (GETUTCDATE()) FOR [__mj_CreatedAt] in sys.default_constraints block (#5567 item 2)', () => {
    const sql = `DECLARE @c NVARCHAR(256);
SELECT @c = dc.name FROM sys.default_constraints dc
WHERE dc.parent_object_id = OBJECT_ID('[__mj].[Widget]');
IF @c IS NOT NULL EXEC('ALTER TABLE [__mj].[Widget] DROP CONSTRAINT ' + @c);
ALTER TABLE [__mj].[Widget] ADD CONSTRAINT [DF_Widget___mj_CreatedAt] DEFAULT (GETUTCDATE()) FOR [__mj_CreatedAt];`;
    const result = convert(sql);
    expect(result).toContain('ALTER TABLE __mj."Widget" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();');
    expect(result).not.toContain('sys.default_constraints');
  });
});

describe('DeclareDmlBlockRule — hardened CHECK constraint lookups (#6252 item 4)', () => {
  it('converts multiple lookups in one block, supports N-prefix, AS alias, optional semicolon, and LOWER(con.conname)', () => {
    const sql = `DECLARE @c1 NVARCHAR(200);
DECLARE @c2 NVARCHAR(200);
SELECT @c1 = cc.name
FROM sys.check_constraints AS cc
JOIN sys.columns AS c ON cc.parent_object_id = c.object_id AND cc.parent_column_id = c.column_id
WHERE cc.parent_object_id = OBJECT_ID(N'[__mj].[Task]')
  AND c.name = N'Status'
  AND cc.name = N'CK_Task_Status'
IF @c1 IS NOT NULL
    EXEC('ALTER TABLE [__mj].[Task] DROP CONSTRAINT ' + @c1);

SELECT @c2 = name
FROM sys.check_constraints
WHERE parent_object_id = OBJECT_ID(N'[__mj].[Task]')
  AND name LIKE N'CK_Task_Priority%'
IF @c2 IS NOT NULL
    EXEC('ALTER TABLE [__mj].[Task] DROP CONSTRAINT ' + @c2);`;
    const result = convert(sql);
    expect(result).not.toMatch(/sys\.check_constraints/i);
    expect(result).not.toMatch(/sys\.columns/i);
    expect(result).not.toMatch(/OBJECT_ID/i);
    expect(result).not.toContain('::regclass');
    expect(result).toContain("con.conrelid = to_regclass('__mj.\"Task\"')");
    expect(result).toContain("LOWER(con.conname) = LOWER('CK_Task_Status')");
    expect(result).toContain("LOWER(con.conname) LIKE LOWER('CK_Task_Priority%')");
    expect(result).toContain('INTO v_c1');
    expect(result).toContain('INTO v_c2');
  });
});

describe('DeclareDmlBlockRule — scalar subquery DECLARE initializers and THROW (#5567 item 5)', () => {
  it('converts DECLARE @ParentID = (SELECT ...) + bare IF THROW + IF NOT EXISTS INSERT', () => {
    const sql = `DECLARE @ParentID UNIQUEIDENTIFIER = (SELECT ID FROM [__mj].[Application] WHERE Name = N'Orders');
IF @ParentID IS NULL THROW 50000, 'Parent application not found', 1;
IF NOT EXISTS (SELECT 1 FROM [__mj].[ApplicationEntity] WHERE ApplicationID = @ParentID)
INSERT INTO [__mj].[ApplicationEntity] (ApplicationID, EntityID) VALUES (@ParentID, '00000000-0000-0000-0000-000000000001');`;

    const result = convert(sql);
    const declareSection = result.slice(result.indexOf('DECLARE'), result.indexOf('BEGIN'));
    const beginSection = result.slice(result.indexOf('BEGIN'));

    // Declaration stays in DECLARE without inline subquery
    expect(declareSection).toContain('v_ParentID UUID;');
    expect(declareSection).not.toContain('SELECT');

    // Assignment runs in BEGIN with converted identifiers and removed N' prefix
    expect(beginSection).toContain(`v_ParentID := (SELECT "ID" FROM __mj."Application" WHERE "Name" = 'Orders');`);
    // Never leaves a bare `(SELECT ...);`
    expect(beginSection).not.toMatch(/^\s*\(SELECT\b/m);

    // Bare IF THROW becomes IF ... THEN RAISE EXCEPTION '%', ...; END IF;
    expect(beginSection).toContain('IF v_ParentID IS NULL THEN');
    expect(beginSection).toContain(`RAISE EXCEPTION '%', 'Parent application not found';`);

    // Bare IF NOT EXISTS INSERT becomes IF ... THEN INSERT ...; END IF;
    expect(beginSection).toContain('IF NOT EXISTS (SELECT 1 FROM __mj."ApplicationEntity" WHERE "ApplicationID" = v_ParentID) THEN');
    expect(beginSection).toContain(`INSERT INTO __mj."ApplicationEntity" ("ApplicationID", "EntityID") VALUES (v_ParentID, '00000000-0000-0000-0000-000000000001');`);
    expect((beginSection.match(/\bEND IF;/g) ?? []).length).toBe(2);

    // No raw T-SQL syntax leaks
    expect(result).not.toMatch(/\bTHROW\b/i);
    expect(result).not.toContain('@ParentID');
    expect(result).not.toContain("N'Orders'");
    expect(result).not.toContain(GAP_MARKER_NEEDS_HAND_AUTHORING);
  });

  it('handles multi-line scalar subquery initializers and chained DECLARE variables referencing earlier vars', () => {
    const sql = `DECLARE @ParentID UNIQUEIDENTIFIER =
    (SELECT ID FROM [__mj].[Application] WHERE Name = N'Orders');
DECLARE @ChildID UNIQUEIDENTIFIER = (
    SELECT ID FROM [__mj].[Application] WHERE ParentID = @ParentID
);
IF @ChildID IS NULL
BEGIN
    THROW 50001, 'Child application missing', 1;
END
IF NOT EXISTS (SELECT 1 FROM [__mj].[ApplicationEntity] WHERE ApplicationID = @ChildID)
INSERT INTO [__mj].[ApplicationEntity] (ApplicationID) VALUES (@ChildID);`;

    const result = convert(sql);
    const declareSection = result.slice(result.indexOf('DECLARE'), result.indexOf('BEGIN'));
    const beginSection = result.slice(result.indexOf('BEGIN'));

    expect(declareSection).toContain('v_ParentID UUID;');
    expect(declareSection).toContain('v_ChildID UUID;');
    expect(beginSection).toContain(`v_ParentID := (SELECT "ID" FROM __mj."Application" WHERE "Name" = 'Orders');`);
    expect(beginSection).toContain(`v_ChildID := ( SELECT "ID" FROM __mj."Application" WHERE "ParentID" = v_ParentID );`);
    expect(beginSection).toContain('IF v_ChildID IS NULL THEN');
    expect(beginSection).toContain(`RAISE EXCEPTION '%', 'Child application missing';`);
    expect((beginSection.match(/\bEND IF;/g) ?? []).length).toBe(2);
    expect(result).not.toMatch(/\bTHROW\b/i);
  });

  it('converts standalone THROW, single-line IF BEGIN THROW END, and string-concatenated THROW messages while ignoring THROW in strings/comments', () => {
    const sql = `DECLARE @Name NVARCHAR(50) = N'Orders';
-- THROW 50000, 'commented out', 1;
IF @Name IS NULL BEGIN THROW 50000, 'Missing ' + @Name, 1; END
PRINT 'Do not THROW away';
THROW 50002, 'Explicit failure', 1;`;

    const result = convert(sql);
    expect(result).toContain(`RAISE EXCEPTION '%', 'Missing ' || v_Name;`);
    expect(result).toContain(`RAISE EXCEPTION '%', 'Explicit failure';`);
    expect(result).toContain(`RAISE NOTICE '%', 'Do not THROW away';`);
    expect(result).toContain(`-- THROW 50000, 'commented out', 1;`);
    expect(result).toContain('END IF;');
    expect(result).not.toContain(GAP_MARKER_NEEDS_HAND_AUTHORING);
  });

  it('emits NeedsHandAuthoring gap marker for bare THROW; rethrow and unconvertible THROW shapes', () => {
    const bareRethrow = `DECLARE @X INT = 1;
IF @X = 1
BEGIN
    THROW;
END`;
    const bareResult = convert(bareRethrow);
    expect(bareResult).toContain(`${GAP_MARKER_NEEDS_HAND_AUTHORING}: THROW`);
    // Raw THROW must only appear inside comment lines, never as live SQL
    const liveLines = bareResult.split('\n').filter((l) => !l.trim().startsWith('--'));
    expect(liveLines.join('\n')).not.toMatch(/\bTHROW\b/i);

    const unconvertible = `DECLARE @Name NVARCHAR(50) = N'Orders';
IF @Name IS NULL THROW 50000, FORMATMESSAGE('Missing %s', @Name), 1;`;
    const unconvResult = convert(unconvertible);
    expect(unconvResult).toContain(`${GAP_MARKER_NEEDS_HAND_AUTHORING}: THROW`);
    const unconvLiveLines = unconvResult.split('\n').filter((l) => !l.trim().startsWith('--'));
    expect(unconvLiveLines.join('\n')).not.toMatch(/\bTHROW\b/i);
  });
});
