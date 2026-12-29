import { describe, it, expect } from 'vitest';
import { AlterTableRule } from '../rules/AlterTableRule.js';
import { CreateConversionContext } from '../rules/types.js';

const rule = new AlterTableRule();
const context = CreateConversionContext('tsql', 'postgres');

function convert(sql: string): string {
  return rule.PostProcess!(sql, sql, context);
}

describe('AlterTableRule', () => {
  describe('metadata', () => {
    it('should have the correct name, priority, and applies-to types', () => {
      expect(rule.Name).toBe('AlterTableRule');
      expect(rule.Priority).toBe(60);
      expect(rule.AppliesTo).toEqual([
        'FK_CONSTRAINT', 'PK_CONSTRAINT', 'CHECK_CONSTRAINT',
        'UNIQUE_CONSTRAINT', 'ENABLE_CONSTRAINT', 'ALTER_TABLE',
      ]);
      expect(rule.BypassSqlglot).toBe(true);
    });
  });

  describe('foreign key constraints', () => {
    it('should add DEFERRABLE INITIALLY DEFERRED to FK constraints', () => {
      const sql = `ALTER TABLE [__mj].[Orders] ADD CONSTRAINT [FK_Orders_Users]
        FOREIGN KEY ([UserID]) REFERENCES [__mj].[Users] ([ID])`;
      const result = convert(sql);
      expect(result).toContain('FOREIGN KEY');
      expect(result).toContain('DEFERRABLE INITIALLY DEFERRED');
    });

    it('should remove WITH NOCHECK from FK constraints', () => {
      const sql = `ALTER TABLE [__mj].[Orders] WITH NOCHECK ADD CONSTRAINT [FK_Orders_Users]
        FOREIGN KEY ([UserID]) REFERENCES [__mj].[Users] ([ID])`;
      const result = convert(sql);
      expect(result).not.toMatch(/WITH\s+NOCHECK/i);
      expect(result).toContain('DEFERRABLE INITIALLY DEFERRED');
    });

    it('should remove WITH CHECK from a non-FK ADD CONSTRAINT', () => {
      // Previously stripped only inside the FOREIGN KEY branch, so this reached
      // PostgreSQL verbatim and failed with `syntax error at or near "WITH"`.
      const sql = `ALTER TABLE [__mj].[Task] WITH CHECK ADD CONSTRAINT [CK_Task_Status]
        CHECK ([Status] IN (N'Active', N'Skipped'))`;
      const result = convert(sql);
      expect(result).not.toMatch(/WITH\s+(NO)?CHECK/i);
      expect(result).toContain('ADD CONSTRAINT "CK_Task_Status"');
    });
  });

  describe('primary key constraints', () => {
    it('should convert PK constraint identifiers', () => {
      const sql = `ALTER TABLE [__mj].[Users] ADD CONSTRAINT [PK_Users]
        PRIMARY KEY CLUSTERED ([ID])`;
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('"PK_Users"');
      expect(result).toContain('PRIMARY KEY');
      expect(result).not.toMatch(/\bCLUSTERED\b/i);
    });
  });

  describe('check constraints', () => {
    it('should convert CHECK constraint identifiers', () => {
      const sql = `ALTER TABLE [__mj].[Items] ADD CONSTRAINT [CK_Items_Status]
        CHECK ([Status] IN (N'Active', N'Inactive'))`;
      const result = convert(sql);
      expect(result).toContain('__mj."Items"');
      expect(result).toContain('CHECK');
      expect(result).toContain("'Active'");
      expect(result).toContain("'Inactive'");
      expect(result).not.toContain("N'");
    });

    it('should not quote CASE expression keywords inside a CHECK body', () => {
      // The mutual-exclusion shape MJ uses (Task assignment, EntityAction dispatch).
      // Quoting these as identifiers produced `syntax error at or near ""WHEN""` and
      // the migration failed to apply on PostgreSQL.
      const sql = `ALTER TABLE [__mj].[Task] ADD CONSTRAINT [CK_Task_Assignment] CHECK (
        (CASE WHEN [UserID] IS NOT NULL THEN 1 ELSE 0 END) +
        (CASE WHEN [AgentID] IS NOT NULL THEN 1 ELSE 0 END) <= 1)`;
      const result = convert(sql);
      for (const kw of ['CASE', 'WHEN', 'THEN', 'ELSE', 'END']) {
        expect(result).not.toContain(`"${kw}"`);
      }
      // control — real columns in the same body must still be quoted
      expect(result).toContain('"UserID"');
      expect(result).toContain('"AgentID"');
    });
  });

  describe('unique constraints', () => {
    it('should convert UNIQUE constraint identifiers', () => {
      const sql = `ALTER TABLE [__mj].[Users] ADD CONSTRAINT [UQ_Users_Email]
        UNIQUE NONCLUSTERED ([Email])`;
      const result = convert(sql);
      expect(result).toContain('__mj."Users"');
      expect(result).toContain('UNIQUE');
      expect(result).not.toMatch(/\bNONCLUSTERED\b/i);
    });
  });

  describe('ENABLE_CONSTRAINT (no-op)', () => {
    it('should convert enable constraint to a comment', () => {
      const sql = `ALTER TABLE [__mj].[Orders] WITH CHECK CHECK CONSTRAINT [FK_Orders_Users]`;
      const result = convert(sql);
      expect(result).toContain('Constraint enable (no-op in PostgreSQL)');
    });
  });

  describe('CLUSTERED / NONCLUSTERED removal', () => {
    it('should remove CLUSTERED keyword', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ADD CONSTRAINT [PK_Foo] PRIMARY KEY CLUSTERED ([ID])`;
      const result = convert(sql);
      expect(result).not.toMatch(/\bCLUSTERED\b/i);
      expect(result).toContain('PRIMARY KEY');
    });

    it('should remove NONCLUSTERED keyword', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ADD CONSTRAINT [UQ_Foo] UNIQUE NONCLUSTERED ([Name])`;
      const result = convert(sql);
      expect(result).not.toMatch(/\bNONCLUSTERED\b/i);
      expect(result).toContain('UNIQUE');
    });
  });

  describe('identifier conversion', () => {
    it('should convert all bracket identifiers to double-quoted identifiers', () => {
      const sql = `ALTER TABLE [__mj].[OrderItems] ADD CONSTRAINT [FK_OrderItems_Orders]
        FOREIGN KEY ([OrderID]) REFERENCES [__mj].[Orders] ([ID])`;
      const result = convert(sql);
      expect(result).toContain('__mj."OrderItems"');
      expect(result).toContain('"FK_OrderItems_Orders"');
      expect(result).toContain('"OrderID"');
      expect(result).toContain('__mj."Orders"');
      expect(result).toContain('"ID"');
      expect(result).not.toContain('[');
      expect(result).not.toContain(']');
    });
  });

  describe('COLLATE removal', () => {
    it('should remove COLLATE clauses from ALTER TABLE statements', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ALTER COLUMN [Name] [nvarchar](100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL`;
      const result = convert(sql);
      expect(result).not.toMatch(/COLLATE/i);
    });
  });

  describe('CHECK constraint string literal preservation', () => {
    it('should not quote PascalCase words inside string literals in CHECK constraints', () => {
      const sql = `ALTER TABLE [__mj].[EntityRelationship] ADD CONSTRAINT [CK_EntityRelationship_DisplayIconType]
        CHECK (([DisplayIconType]='None' OR [DisplayIconType]='Custom' OR [DisplayIconType]='Related Entity Icon'))`;
      const result = convert(sql);
      expect(result).toContain("'Related Entity Icon'");
      expect(result).not.toContain('"Entity"');
    });
  });

  describe('ALTER COLUMN type + nullability (#5539, #3345)', () => {
    it('should emit BOTH TYPE and SET NOT NULL for ALTER COLUMN TYPE NOT NULL', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ALTER COLUMN [Status] [nvarchar](20) NOT NULL`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "Status" TYPE VARCHAR(20), ALTER COLUMN "Status" SET NOT NULL');
      expect(result).not.toMatch(/nvarchar.*NOT NULL/i);
    });

    it('should emit BOTH TYPE and DROP NOT NULL for ALTER COLUMN TYPE NULL', () => {
      const sql = `ALTER TABLE [__mj].[DuplicateRun] ALTER COLUMN [SourceListID] [uniqueidentifier] NULL`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "SourceListID" TYPE UUID, ALTER COLUMN "SourceListID" DROP NOT NULL');
      expect(result).not.toMatch(/uniqueidentifier.*NULL/i);
    });

    it('should emit BOTH TYPE and DROP NOT NULL for ALTER COLUMN with sized type and NULL', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ALTER COLUMN [Name] [nvarchar](100) NULL`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "Name" TYPE VARCHAR(100), ALTER COLUMN "Name" DROP NOT NULL');
    });

    it('should default omitted nullability in T-SQL ALTER COLUMN to DROP NOT NULL', () => {
      const sql = `ALTER TABLE [__mj].[T] ALTER COLUMN [C] NVARCHAR(500);`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "C" TYPE VARCHAR(500), ALTER COLUMN "C" DROP NOT NULL');
    });

    it('should preserve multi-word PostgreSQL types without truncating', () => {
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [Price] DOUBLE PRECISION NOT NULL'))
        .toContain('ALTER COLUMN "Price" TYPE DOUBLE PRECISION, ALTER COLUMN "Price" SET NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [Bio] CHARACTER VARYING(250) NULL'))
        .toContain('ALTER COLUMN "Bio" TYPE CHARACTER VARYING(250), ALTER COLUMN "Bio" DROP NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [At1] TIMESTAMP WITH TIME ZONE NOT NULL'))
        .toContain('ALTER COLUMN "At1" TYPE TIMESTAMP WITH TIME ZONE, ALTER COLUMN "At1" SET NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [At2] TIMESTAMP WITHOUT TIME ZONE NULL'))
        .toContain('ALTER COLUMN "At2" TYPE TIMESTAMP WITHOUT TIME ZONE, ALTER COLUMN "At2" DROP NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [T1] TIME WITH TIME ZONE NOT NULL'))
        .toContain('ALTER COLUMN "T1" TYPE TIME WITH TIME ZONE, ALTER COLUMN "T1" SET NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [T2] TIME WITHOUT TIME ZONE'))
        .toContain('ALTER COLUMN "T2" TYPE TIME WITHOUT TIME ZONE, ALTER COLUMN "T2" DROP NOT NULL');
    });

    it('should clamp DATETIME2(7) / DATETIMEOFFSET(7) precision to 6 and keep DATETIME2 → TIMESTAMPTZ', () => {
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [A] DATETIME2(7) NOT NULL'))
        .toContain('ALTER COLUMN "A" TYPE TIMESTAMPTZ(6), ALTER COLUMN "A" SET NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [B] DATETIMEOFFSET(7) NULL'))
        .toContain('ALTER COLUMN "B" TYPE TIMESTAMPTZ(6), ALTER COLUMN "B" DROP NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [C] DATETIME2 NOT NULL'))
        .toContain('ALTER COLUMN "C" TYPE TIMESTAMPTZ, ALTER COLUMN "C" SET NOT NULL');
      expect(convert('ALTER TABLE [__mj].[T] ALTER COLUMN [D] DATETIME2(3) NULL'))
        .toContain('ALTER COLUMN "D" TYPE TIMESTAMPTZ(3), ALTER COLUMN "D" DROP NOT NULL');
    });

    it('should wrap ALTER COLUMN ... TYPE and DROP COLUMN in dependent-object rebuild DO $do$ block (#5539, #3345)', () => {
      const alterRes = convert('ALTER TABLE [__mj].[User] ALTER COLUMN [Email] NVARCHAR(500) NOT NULL;');
      expect(alterRes).toContain('DO $do$');
      expect(alterRes).toContain(`v_target_schema CONSTANT TEXT := '__mj';`);
      expect(alterRes).toContain(`v_target_name CONSTANT TEXT := 'User';`);
      expect(alterRes).toContain(`v_columns CONSTANT TEXT[] := ARRAY['Email']::TEXT[];`);
      expect(alterRes).toContain('EXCEPTION WHEN feature_not_supported OR dependent_objects_still_exist THEN');
      expect(alterRes).toContain('WITH RECURSIVE deps');
      expect(alterRes).toContain('pg_catalog.pg_depend');
      expect(alterRes).toContain('pg_catalog.pg_rewrite');
      expect(alterRes).toContain('pg_catalog.pg_attribute');
      expect(alterRes).toContain('pg_catalog.pg_get_viewdef');
      expect(alterRes).toContain('pg_catalog.pg_get_functiondef');
      expect(alterRes).toContain('DROP %s IF EXISTS %I.%I CASCADE');
      expect(alterRes).toContain('CREATE %s %I.%I AS %s');
      expect(alterRes).toContain('Could not restore dependent view');
      expect(alterRes).toContain('Could not restore dependent function');
      expect(alterRes).toContain('Could not restore grants on');
      expect(alterRes).toContain('$vsql$ALTER TABLE __mj."User" ALTER COLUMN "Email" TYPE VARCHAR(500), ALTER COLUMN "Email" SET NOT NULL$vsql$');
      expect(alterRes.trimEnd().endsWith('$do$;')).toBe(true);

      const dropRes = convert('ALTER TABLE [__mj].[Action] DROP COLUMN [OldField];');
      expect(dropRes).toContain('DO $do$');
      expect(dropRes).toContain(`v_target_schema CONSTANT TEXT := '__mj';`);
      expect(dropRes).toContain(`v_target_name CONSTANT TEXT := 'Action';`);
      expect(dropRes).toContain(`v_columns CONSTANT TEXT[] := ARRAY['OldField']::TEXT[];`);
      expect(dropRes).toContain('EXCEPTION WHEN feature_not_supported OR dependent_objects_still_exist THEN');
      expect(dropRes).toContain('DROP %s IF EXISTS %I.%I CASCADE');
      expect(dropRes).toContain('CREATE %s %I.%I AS %s');
      expect(dropRes).toContain('$vsql$ALTER TABLE __mj."Action" DROP COLUMN "OldField"$vsql$');
      expect(dropRes.trimEnd().endsWith('$do$;')).toBe(true);
    });

    // PostgreSQL compares v_target_name to pg_class as a string, so it must be the name the ALTER
    // runs against. The final pass quotes a PascalCase name after a schema (`__mj.Foo` → `__mj."Foo"`),
    // so an unbracketed reference keeps its case; a lower-case one is left to PostgreSQL's folding.
    it('looks up an unbracketed PascalCase table under the name the ALTER runs against', () => {
      const result = convert(`ALTER TABLE __mj.DuplicateRun ALTER COLUMN EntityDocumentID UNIQUEIDENTIFIER NULL`);
      expect(result).toContain(`v_target_name CONSTANT TEXT := 'DuplicateRun';`);
      expect(result).toContain('$vsql$ALTER TABLE __mj."DuplicateRun" ALTER COLUMN "EntityDocumentID" TYPE UUID');
    });

    it('gives the same lookup for the bracketed and unbracketed forms of a statement', () => {
      const bracketed = convert(`ALTER TABLE [__mj].[DuplicateRun] ALTER COLUMN [EntityDocumentID] UNIQUEIDENTIFIER NULL`);
      const bare = convert(`ALTER TABLE __mj.DuplicateRun ALTER COLUMN EntityDocumentID UNIQUEIDENTIFIER NULL`);
      const lookup = (sql: string) => sql.match(/v_target_(?:schema|name) CONSTANT TEXT := '[^']*';/g);
      expect(lookup(bare)).toEqual(lookup(bracketed));
    });

    it('folds an unquoted lower-case table name, as PostgreSQL does when the ALTER runs', () => {
      const result = convert(`ALTER TABLE __mj.lower_tbl ALTER COLUMN Baz NVARCHAR(500) NOT NULL`);
      expect(result).toContain(`v_target_name CONSTANT TEXT := 'lower_tbl';`);
      expect(result).toContain('$vsql$ALTER TABLE __mj.lower_tbl ALTER COLUMN');
    });

    it('preserves Flyway schema placeholders in v_target_schema and $vsql$', () => {
      const result = convert('ALTER TABLE [${flyway:defaultSchema}].[T] ALTER COLUMN [Name] NVARCHAR(500) NULL;');
      expect(result).toContain(`v_target_schema CONSTANT TEXT := '\${flyway:defaultSchema}';`);
      expect(result).toContain(`v_target_name CONSTANT TEXT := 'T';`);
      expect(result).toContain('$vsql$ALTER TABLE ${flyway:defaultSchema}."T" ALTER COLUMN "Name" TYPE VARCHAR(500), ALTER COLUMN "Name" DROP NOT NULL$vsql$');
    });

    it('should NOT wrap ADD COLUMN or ADD CONSTRAINT in a dependent-view DO block', () => {
      const addRes = convert('ALTER TABLE [__mj].[Foo] ADD [Bar] NVARCHAR(100) NULL;');
      expect(addRes).not.toContain('DO $$');
      expect(addRes).not.toContain('DO $do$');
    });

    it('should convert adjacent semicolon-less ALTER TABLE ... ALTER COLUMN statements', () => {
      const sql = [
        'ALTER TABLE [__mj].[Foo] ALTER COLUMN [ColA] NVARCHAR(100) NOT NULL',
        'ALTER TABLE [__mj].[Foo] ALTER COLUMN [ColB] NVARCHAR(200) NULL',
        'ALTER TABLE [__mj].[Bar] ALTER COLUMN [ColC] INT',
      ].join('\n');
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "ColA" TYPE VARCHAR(100), ALTER COLUMN "ColA" SET NOT NULL');
      expect(result).toContain('ALTER COLUMN "ColB" TYPE VARCHAR(200), ALTER COLUMN "ColB" DROP NOT NULL');
      expect(result).toContain('ALTER COLUMN "ColC" TYPE INTEGER, ALTER COLUMN "ColC" DROP NOT NULL');
      expect(result).toContain(`v_columns CONSTANT TEXT[] := ARRAY['ColA']::TEXT[];`);
      expect(result).toContain(`v_columns CONSTANT TEXT[] := ARRAY['ColB']::TEXT[];`);
      expect(result).toContain(`v_columns CONSTANT TEXT[] := ARRAY['ColC']::TEXT[];`);
    });

    it('should handle multi-line ALTER COLUMN where nullability appears on the next line', () => {
      const sql = 'ALTER TABLE [__mj].[Foo]\n  ALTER COLUMN [Status] NVARCHAR(50)\n  NOT NULL;';
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN "Status" TYPE VARCHAR(50), ALTER COLUMN "Status" SET NOT NULL');
    });
  });

  describe('ADD COLUMN idempotency (IF NOT EXISTS)', () => {
    // PG migrations need idempotent DDL: CI's Step 5b re-applies each V-migration
    // on top of the already-migrated DB, and Skyway can re-run a migration after a
    // partial-commit failure. ADD COLUMN without IF NOT EXISTS errors on duplicate.
    // T-SQL ADD COLUMN also errors on duplicate, so emitting IF NOT EXISTS is strictly
    // more permissive — never weaker than the source semantics.
    it('should emit ADD COLUMN IF NOT EXISTS for a single ADD', () => {
      const sql = `ALTER TABLE [__mj].[ComponentLibrary] ADD [UsageInstructions] [NVARCHAR](MAX) NULL`;
      const result = convert(sql);
      expect(result).toContain('ADD COLUMN IF NOT EXISTS');
      expect(result).toContain('"UsageInstructions"');
      expect(result).not.toMatch(/ADD COLUMN\s+"UsageInstructions"/);
    });

    it('should emit IF NOT EXISTS on every column in a multi-column ADD', () => {
      const sql = `ALTER TABLE [__mj].[Entity]
        ADD [Col1] [NVARCHAR](100) NULL,
            [Col2] [BIT] NOT NULL DEFAULT 1`;
      const result = convert(sql);
      const matches = result.match(/ADD COLUMN IF NOT EXISTS/g) || [];
      expect(matches.length).toBe(2);
      expect(result).toContain('"Col1"');
      expect(result).toContain('"Col2"');
    });

    it('should NOT emit IF NOT EXISTS for ADD CONSTRAINT', () => {
      const sql = `ALTER TABLE [__mj].[Orders] ADD CONSTRAINT [PK_Orders] PRIMARY KEY ([ID])`;
      const result = convert(sql);
      expect(result).toContain('ADD CONSTRAINT');
      expect(result).not.toContain('IF NOT EXISTS');
    });
  });

  describe('Boolean DEFAULT conversion in ADD COLUMN', () => {
    it('should convert BIT DEFAULT 1 to BOOLEAN DEFAULT TRUE', () => {
      const sql = `ALTER TABLE [__mj].[AIAgent] ADD [AllowEphemeralClientTools] [BIT] NOT NULL DEFAULT 1`;
      const result = convert(sql);
      expect(result).toContain('BOOLEAN');
      expect(result).toContain('DEFAULT TRUE');
      expect(result).not.toContain('DEFAULT 1');
    });

    it('should convert BIT DEFAULT 0 to BOOLEAN DEFAULT FALSE', () => {
      const sql = `ALTER TABLE [__mj].[Entity] ADD [SupportsGeoCoding] [BIT] NOT NULL DEFAULT 0`;
      const result = convert(sql);
      expect(result).toContain('BOOLEAN');
      expect(result).toContain('DEFAULT FALSE');
      expect(result).not.toContain('DEFAULT 0');
    });

    it('should handle multiple BOOLEAN columns in one ALTER TABLE', () => {
      const sql = `ALTER TABLE [__mj].[Entity]
        ADD [AutoUpdateFullTextSearch] [BIT] NOT NULL DEFAULT 1,
            [SupportsGeoCoding] [BIT] NOT NULL DEFAULT 0`;
      const result = convert(sql);
      expect(result).toContain('DEFAULT TRUE');
      expect(result).toContain('DEFAULT FALSE');
    });

    it('should convert inline named CONSTRAINT DEFAULT spanning newlines', () => {
      // CodeGen / hand-written form: the named default constraint sits on its own
      // line after `BIT NOT NULL`, so BOOLEAN and DEFAULT 1 end up on separate lines.
      const sql = `ALTER TABLE [__mj].[AIAgent] ADD
    AllowMemoryWrite BIT NOT NULL
    CONSTRAINT DF_AIAgent_AllowMemoryWrite DEFAULT 1;`;
      const result = convert(sql);
      expect(result).toContain('BOOLEAN');
      expect(result).toContain('DEFAULT TRUE');
      expect(result).toContain('DF_AIAgent_AllowMemoryWrite'); // constraint name preserved
      expect(result).not.toMatch(/DEFAULT\s+1\b/);
    });

    it('should NOT convert an integer column DEFAULT 1 that follows a defaultless BOOLEAN column', () => {
      // Safety: the boolean-default rewrite must not span the comma into the
      // integer column's DEFAULT.
      const sql = `ALTER TABLE [__mj].[Foo]
        ADD [IsActive] [BIT] NOT NULL,
            [RetryCount] [INT] NOT NULL DEFAULT 1`;
      const result = convert(sql);
      expect(result).toMatch(/DEFAULT\s+1\b/); // integer default left intact
      expect(result).not.toContain('DEFAULT TRUE');
    });
  });

  describe('DEFAULT FOR column', () => {
    it('should convert ADD DEFAULT val FOR col to ALTER COLUMN SET DEFAULT', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ADD DEFAULT 0.7 FOR [Threshold]`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN');
      expect(result).toContain('SET DEFAULT');
      expect(result).toContain('0.7');
    });

    it('should convert ADD CONSTRAINT name DEFAULT val FOR col', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ADD CONSTRAINT [DF_Foo_Status] DEFAULT 'Active' FOR [Status]`;
      const result = convert(sql);
      expect(result).toContain('ALTER COLUMN');
      expect(result).toContain('SET DEFAULT');
      expect(result).not.toContain('DF_Foo_Status');
    });

    it('should convert DROP CONSTRAINT DF_* to dual-case DROP CONSTRAINT IF EXISTS (#6252)', () => {
      const sql = `ALTER TABLE [__mj].[AIAgentUserPolicy] DROP CONSTRAINT [DF_AIAgentUserPolicy_CoordinationMode];`;
      const result = convert(sql);
      expect(result).toContain(
        'ALTER TABLE __mj."AIAgentUserPolicy" DROP CONSTRAINT IF EXISTS "DF_AIAgentUserPolicy_CoordinationMode", DROP CONSTRAINT IF EXISTS df_aiagentuserpolicy_coordinationmode;'
      );
      expect(result).not.toMatch(/DROP\s+CONSTRAINT\s+"DF_/i);
    });

    it('should not double IF EXISTS on already guarded DROP CONSTRAINT DF_*', () => {
      const sql = `ALTER TABLE [__mj].[AIAgentUserPolicy] DROP CONSTRAINT IF EXISTS [DF_AIAgentUserPolicy_CoordinationMode];`;
      const result = convert(sql);
      expect(result).toContain('DROP CONSTRAINT IF EXISTS "DF_AIAgentUserPolicy_CoordinationMode"');
      expect(result).toContain('DROP CONSTRAINT IF EXISTS df_aiagentuserpolicy_coordinationmode');
      expect(result).not.toContain('IF EXISTS IF EXISTS');
    });

    it('should emit DO $$ block with RAISE EXCEPTION for unguarded mixed-case DROP CONSTRAINT (#6252 item 4)', () => {
      const mixed = convert('ALTER TABLE [__mj].[Foo] DROP CONSTRAINT [CK_Foo_Bar];');
      expect(mixed).toContain('DO $$');
      expect(mixed).toContain('FROM pg_catalog.pg_constraint');
      expect(mixed).toContain(`WHERE conrelid = to_regclass('__mj."Foo"')`);
      expect(mixed).toContain(`AND conname IN ('CK_Foo_Bar', 'ck_foo_bar')`);
      expect(mixed).toContain(`EXECUTE format('ALTER TABLE __mj."Foo" DROP CONSTRAINT %I', v_conname);`);
      expect(mixed).toContain(
        `RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_Foo_Bar', 'ck_foo_bar', '__mj."Foo"';`
      );
      expect(mixed).not.toContain('DROP CONSTRAINT IF EXISTS');
    });

    it('should emit dual-case DROP CONSTRAINT IF EXISTS for already-guarded mixed-case DROP CONSTRAINT (#6252 item 4)', () => {
      const guarded = convert('ALTER TABLE [__mj].[Foo] DROP CONSTRAINT IF EXISTS [CK_Foo_Bar];');
      expect(guarded).toContain(
        'ALTER TABLE __mj."Foo" DROP CONSTRAINT IF EXISTS "CK_Foo_Bar", DROP CONSTRAINT IF EXISTS ck_foo_bar;'
      );
      expect(guarded).not.toContain('DO $$');
    });

    it('should emit a single DROP CONSTRAINT for already-lowercase constraint names (#6252 item 4)', () => {
      const lower = convert('ALTER TABLE [__mj].[Foo] DROP CONSTRAINT [ck_foo_bar];');
      expect(lower).toContain('ALTER TABLE __mj."Foo" DROP CONSTRAINT "ck_foo_bar";');
      expect(lower).not.toContain(', DROP CONSTRAINT');
      expect(lower).not.toContain('DO $$');
    });

    it('should keep unguarded DROP CONSTRAINT [DF_*] as idempotent IF EXISTS rather than strict DO block (#6252)', () => {
      const dfDrop = convert('ALTER TABLE [__mj].[ProbeT] DROP CONSTRAINT [DF_ProbeT_Mode];');
      expect(dfDrop).toContain('DROP CONSTRAINT IF EXISTS "DF_ProbeT_Mode"');
      expect(dfDrop).not.toContain('DO $$');
      expect(dfDrop).not.toContain('RAISE EXCEPTION');
    });

    it('should quote unbracketed mixed-case table references inside strict DROP CONSTRAINT DO blocks (#6252)', () => {
      const unbracketed = convert('ALTER TABLE __mj.ProbeAction DROP CONSTRAINT CHK_ProbeAction_Type;');
      expect(unbracketed).toContain('DO $$');
      expect(unbracketed).toContain(`WHERE conrelid = to_regclass('__mj."ProbeAction"')`);
      expect(unbracketed).toContain(`EXECUTE format('ALTER TABLE __mj."ProbeAction" DROP CONSTRAINT %I', v_conname);`);
      expect(unbracketed).toContain(
        `RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CHK_ProbeAction_Type', 'chk_probeaction_type', '__mj."ProbeAction"';`
      );

      const withMacro = convert('ALTER TABLE ${flyway:defaultSchema}.ProbeAction DROP CONSTRAINT CHK_ProbeAction_Type;');
      expect(withMacro).toContain(`WHERE conrelid = to_regclass('\${flyway:defaultSchema}."ProbeAction"')`);
      expect(withMacro).toContain(`EXECUTE format('ALTER TABLE \${flyway:defaultSchema}."ProbeAction" DROP CONSTRAINT %I', v_conname);`);
    });
  });

  describe('string literal preservation (#5567 item 3)', () => {
    it('preserves T-SQL type names and keywords inside DEFAULT string literals', () => {
      const sql = `ALTER TABLE [__mj].[EntityField] ADD [TypeName] [NVARCHAR](50) NOT NULL DEFAULT 'nvarchar', [Kind] [NVARCHAR](50) NOT NULL DEFAULT 'bit', [When] [NVARCHAR](50) NOT NULL DEFAULT 'datetime', [Img] [NVARCHAR](50) NOT NULL DEFAULT 'image'`;
      const result = convert(sql);
      expect(result).toContain("DEFAULT 'nvarchar'");
      expect(result).toContain("DEFAULT 'bit'");
      expect(result).toContain("DEFAULT 'datetime'");
      expect(result).toContain("DEFAULT 'image'");
      expect(result).toContain('VARCHAR(50)');
    });

    it('preserves CLUSTERED/NONCLUSTERED/ON PRIMARY/GETUTCDATE inside string literals', () => {
      const sql = `ALTER TABLE [__mj].[Log] ADD [Note] NVARCHAR(200) DEFAULT 'NONCLUSTERED ON PRIMARY GETUTCDATE()'`;
      const result = convert(sql);
      expect(result).toContain("DEFAULT 'NONCLUSTERED ON PRIMARY GETUTCDATE()'");
    });
  });

  describe('output formatting', () => {
    it('should ensure output ends with semicolon and newline', () => {
      const sql = `ALTER TABLE [__mj].[Foo] ADD CONSTRAINT [PK_Foo] PRIMARY KEY ([ID])`;
      const result = convert(sql);
      expect(result).toMatch(/;\n$/);
    });
  });
});
