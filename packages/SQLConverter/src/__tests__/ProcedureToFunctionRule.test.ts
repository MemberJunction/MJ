import { describe, it, expect } from 'vitest';
import { ProcedureToFunctionRule } from '../rules/ProcedureToFunctionRule.js';
import { CreateConversionContext } from '../rules/types.js';

const rule = new ProcedureToFunctionRule();
const context = CreateConversionContext('tsql', 'postgres');
// Populate CreatedViews with views referenced by tests
context.CreatedViews.add('vwUsers');

function convert(sql: string): string {
  return rule.PostProcess!(sql, sql, context);
}

describe('ProcedureToFunctionRule', () => {
  describe('basic procedure conversion', () => {
    it('should convert a simple CRUD procedure', () => {
      const input = `CREATE PROCEDURE [__mj].[spCreateUser]
    @FirstName nvarchar(100),
    @LastName nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[User] ([FirstName], [LastName])
    VALUES (@FirstName, @LastName)

    SELECT * FROM [__mj].[vwUsers] WHERE [ID] = SCOPE_IDENTITY()
END`;

      const result = convert(input);
      expect(result).toContain('CREATE OR REPLACE FUNCTION __mj."spCreateUser"');
      expect(result).toContain('p_FirstName');
      expect(result).toContain('p_LastName');
      expect(result).toContain('VARCHAR(100)');
      expect(result).toContain('RETURNS SETOF __mj."vwUsers"');
      expect(result).toContain('$$ LANGUAGE plpgsql;');
      expect(result).not.toContain('SET NOCOUNT ON');
    });

    it('should declare RETURNS TABLE (not VOID) for a scalar SELECT @var AS Alias result', () => {
      // A proc that returns a row-count status: `SELECT @RowsAffected AS Extended`.
      // The body becomes RETURN QUERY, which PG rejects in a VOID function — the
      // return type MUST be TABLE(...) with the column type inferred from the DECLARE.
      const input = `CREATE PROCEDURE [__mj].[spExtendLease]
    @JobID UNIQUEIDENTIFIER
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @RowsAffected INT;
    UPDATE [__mj].[ScheduledJob] SET [Foo] = 1 WHERE [ID] = @JobID;
    SET @RowsAffected = @@ROWCOUNT;
    SELECT @RowsAffected AS Extended;
END`;
      const result = convert(input);
      expect(result).toContain('RETURNS TABLE("Extended" INTEGER)');
      expect(result).not.toContain('RETURNS VOID');
      // The body's RETURN QUERY must now be legal against the SETOF/TABLE return.
      expect(result).toMatch(/RETURN QUERY\s+SELECT/i);
    });

    it('JSON-arg CRUD: INSERT omits keys that are absent OR explicitly JSON null (so column DEFAULT applies)', () => {
      // A wide CRUD sproc (>90 params) is converted to the p_data JSONB shape. A
      // present-but-null key (e.g. metadata-sync passing OwnerUserID = NULL) must be
      // treated like an absent key so the column DEFAULT applies — otherwise an
      // explicit NULL is inserted and a defaulted NOT NULL column blows up.
      const params = Array.from({ length: 95 }, (_, i) => `    @Field${i} nvarchar(50)`).join(',\n');
      const cols = Array.from({ length: 95 }, (_, i) => `[Field${i}]`).join(', ');
      const vals = Array.from({ length: 95 }, (_, i) => `@Field${i}`).join(', ');
      const input = `CREATE PROCEDURE [__mj].[spCreateWideThing]
    @ID uniqueidentifier,
${params}
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[WideThing] ([ID], ${cols}) VALUES (@ID, ${vals});
    SELECT * FROM [__mj].[vwWideThings] WHERE [ID] = @ID;
END`;
      const result = convert(input);
      expect(result).toContain('p_data JSONB'); // confirms JSON-arg path was taken
      // The presence test must also exclude JSON null.
      expect(result).toContain("jsonb_typeof(p_data->v_field_name) <> 'null'");
      expect(result).toMatch(/IF p_data \? v_field_name AND jsonb_typeof/);
    });

    it('should handle CREATE PROC (short form)', () => {
      const input = `CREATE PROC [__mj].[spGetUser]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    SELECT * FROM [__mj].[vwUsers] WHERE [ID] = @ID
END`;

      const result = convert(input);
      expect(result).toContain('CREATE OR REPLACE FUNCTION __mj."spGetUser"');
      expect(result).toContain('p_ID UUID');
    });

    it('should handle procedure with no parameters', () => {
      const input = `CREATE PROCEDURE [__mj].[spGetAllUsers]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT * FROM [__mj].[vwUsers]
END`;

      const result = convert(input);
      expect(result).toContain('CREATE OR REPLACE FUNCTION __mj."spGetAllUsers"()');
    });
  });

  describe('orphaned deprecated-entity sprocs', () => {
    it('should emit an INTENTIONAL skip for a sproc returning a deprecated/orphaned view', () => {
      const input = `CREATE PROCEDURE [__mj].[spCreateEntityBehavior]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[EntityBehavior] ([Name]) VALUES (@Name)
    SELECT * FROM [__mj].[vwEntityBehaviors] WHERE [ID] = SCOPE_IDENTITY()
END`;

      const result = convert(input);
      expect(result).toContain('-- SKIPPED (INTENTIONAL)');
      expect(result).toContain('vwEntityBehaviors');
      // Must NOT emit a function whose RETURNS SETOF targets the missing view.
      expect(result).not.toContain('CREATE OR REPLACE FUNCTION');
      expect(result).not.toMatch(/RETURNS SETOF __mj\."vw/);
    });

    it('should still emit a normal sproc whose return view is not orphaned', () => {
      const input = `CREATE PROCEDURE [__mj].[spCreateUser]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[User] ([Name]) VALUES (@Name)
    SELECT * FROM [__mj].[vwUsers] WHERE [ID] = SCOPE_IDENTITY()
END`;

      const result = convert(input);
      expect(result).not.toContain('-- SKIPPED');
      expect(result).toContain('CREATE OR REPLACE FUNCTION __mj."spCreateUser"');
      expect(result).toContain('RETURNS SETOF __mj."vwUsers"');
    });
  });

  describe('parameter conversion', () => {
    it('should convert parameter types', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier,
    @Name nvarchar(100),
    @Active bit,
    @Count int,
    @Amount money,
    @Created datetimeoffset
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('p_ID UUID');
      expect(result).toContain('p_Name VARCHAR(100)');
      expect(result).toContain('p_Active BOOLEAN');
      expect(result).toContain('p_Count INTEGER');
      expect(result).toContain('p_Amount NUMERIC(19,4)');
      expect(result).toContain('p_Created TIMESTAMPTZ');
    });

    it('should handle default parameter values', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier,
    @Active bit = 1,
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('p_Active BOOLEAN DEFAULT TRUE');
      // Name should get DEFAULT NULL since it comes after a defaulted param
      expect(result).toContain('p_Name VARCHAR(100) DEFAULT NULL');
    });

    it('keeps OUTPUT params as IN when the procedure returns rows', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('IN p_ID UUID');
      expect(result).not.toContain('INOUT');
    });

    it('parses tab-separated params, defaults with OUTPUT, and a default that ends in OUT', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @Count\t\tint\t=\t5 OUTPUT,
    @Mode nvarchar(20) = 'TIMEOUT',
    @Amount decimal(18, 2) OUT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('p_Count INTEGER DEFAULT 5');
      expect(result).toContain("p_Mode VARCHAR(20) DEFAULT 'TIMEOUT'");
      expect(result).toMatch(/p_Amount NUMERIC\(18,\s?2\)/);
    });

    it('parses a long whitespace run in a param quickly', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @A ${'\t'.repeat(50000)}int
AS
BEGIN
    SELECT 1
END`;

      const started = Date.now();
      convert(input);
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('should convert BIT default 0 to FALSE', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @Active bit = 0
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('DEFAULT FALSE');
    });
  });

  describe('body conversion', () => {
    it('should convert @variables to p_ prefix', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @TempVar nvarchar(100)
    SET @TempVar = @ID
END`;

      const result = convert(input);
      expect(result).toContain('p_TempVar');
      expect(result).toContain('p_ID');
      expect(result).not.toContain('@TempVar');
      expect(result).not.toContain('@ID');
    });

    it('should convert DECLARE to plpgsql DECLARE block', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Count int;
    DECLARE @Name nvarchar(100);
    SET @Count = 0
END`;

      const result = convert(input);
      expect(result).toContain('DECLARE');
      expect(result).toContain('p_Count INTEGER;');
      expect(result).toContain('p_Name VARCHAR(100);');
    });

    it('should convert SET assignments to :=', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Count int;
    SET @Count = 42
END`;

      const result = convert(input);
      expect(result).toContain(':=');
      expect(result).not.toMatch(/\bSET\s+p_Count\s*=/);
    });

    it('should convert ISNULL to COALESCE', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT ISNULL(@Name, 'default')
END`;

      const result = convert(input);
      expect(result).toContain('COALESCE(');
      expect(result).not.toContain('ISNULL');
    });

    // After bit→boolean param translation, body comparisons against integer
    // literals (`= 1` / `= 0` / `<> 1` / `!= 0`) become `boolean = integer`
    // and PG rejects them at call time. Coerce literals to TRUE/FALSE for any
    // param that was translated to boolean.
    describe('boolean-param body comparison coercion', () => {
      it('should rewrite `<bool_param> = 1` to `= TRUE`', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @Active bit = 0
AS
BEGIN
    UPDATE __mj.Test SET "Status" = 'On' WHERE @Active = 1;
END`;
        const result = convert(input);
        expect(result).toContain('p_Active = TRUE');
        expect(result).not.toMatch(/p_Active\s*=\s*1\b/);
      });

      it('should rewrite `<bool_param> = 0` to `= FALSE`', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @Active bit = 0
AS
BEGIN
    UPDATE __mj.Test SET "Status" = 'Off' WHERE @Active = 0;
END`;
        const result = convert(input);
        expect(result).toContain('p_Active = FALSE');
        expect(result).not.toMatch(/p_Active\s*=\s*0\b/);
      });

      it('should rewrite `<> 1` and `<> 0` for boolean params', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @A bit = 0,
    @B bit = 0
AS
BEGIN
    SELECT 1 WHERE @A <> 1 AND @B <> 0;
END`;
        const result = convert(input);
        expect(result).toContain('p_A <> TRUE');
        expect(result).toContain('p_B <> FALSE');
      });

      it('should rewrite `!= 1` and `!= 0` for boolean params', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @A bit = 0,
    @B bit = 0
AS
BEGIN
    SELECT 1 WHERE @A != 1 AND @B != 0;
END`;
        const result = convert(input);
        expect(result).toContain('p_A != TRUE');
        expect(result).toContain('p_B != FALSE');
      });

      it('should rewrite the tolerant-SP CASE WHEN _Clear pattern', () => {
        // Real-world shape: nullable column with _Clear companion bit param
        // gets a CASE WHEN <param>_Clear = 1 THEN NULL ELSE COALESCE(...) END
        // emitted into the SET clause. This is exactly what trips
        // V202605032236 Metadata_Sync at call time on PG.
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier,
    @Name_Clear bit = 0,
    @Name nvarchar(100)
AS
BEGIN
    UPDATE __mj.Test
    SET "Name" = CASE WHEN @Name_Clear = 1 THEN NULL ELSE COALESCE(@Name, "Name") END
    WHERE "ID" = @ID;
END`;
        const result = convert(input);
        expect(result).toContain('CASE WHEN p_Name_Clear = TRUE THEN NULL ELSE');
        expect(result).not.toMatch(/p_Name_Clear\s*=\s*1\b/);
      });

      it('should NOT rewrite integer literals for non-boolean params', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @Code int
AS
BEGIN
    SELECT 1 WHERE @Code = 1;
END`;
        const result = convert(input);
        // p_Code is int, not boolean — `= 1` is a legitimate integer compare,
        // must not be touched.
        expect(result).toMatch(/p_Code\s*=\s*1\b/);
        expect(result).not.toContain('p_Code = TRUE');
      });

      it('should NOT confuse `!= 1` with `= 1` (operator-overlap guard)', () => {
        const input = `CREATE PROCEDURE [__mj].[spTest]
    @A bit = 0
AS
BEGIN
    SELECT 1 WHERE @A != 1;
END`;
        const result = convert(input);
        // Must produce `!= TRUE`, not `! = TRUE` or `= TRUE`
        expect(result).toContain('p_A != TRUE');
        expect(result).not.toContain('!= 1');
      });
    });

    it('should convert GETUTCDATE to NOW()', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Now datetime;
    SET @Now = GETUTCDATE()
END`;

      const result = convert(input);
      expect(result).toContain('NOW()');
      expect(result).not.toContain('GETUTCDATE');
    });

    it('should convert RAISERROR to RAISE EXCEPTION', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    RAISERROR('Something went wrong', 16, 1);
END`;

      const result = convert(input);
      expect(result).toContain("RAISE EXCEPTION 'Something went wrong'");
    });

    it('should convert ERROR_MESSAGE to SQLERRM', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT ERROR_MESSAGE()
END`;

      const result = convert(input);
      expect(result).toContain('SQLERRM');
    });

    it('should remove OUTPUT INSERTED clauses', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[TestTable] ([Name])
    OUTPUT INSERTED.*
    VALUES ('test')
END`;

      const result = convert(input);
      expect(result).not.toContain('OUTPUT INSERTED');
    });

    it('should handle @@ROWCOUNT', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [__mj].[TestTable] SET [Name] = 'test' WHERE [ID] = @ID
    IF @@ROWCOUNT > 0
        SELECT 'success'
END`;

      const result = convert(input);
      expect(result).toContain('_v_row_count');
      expect(result).toContain('_v_row_count INTEGER;');
      expect(result).not.toContain('@@ROWCOUNT');
    });

    it('should convert uncommented spUpdate IF @@ROWCOUNT = 0 SELECT TOP 0 ... ELSE SELECT ... to IF NOT FOUND THEN ... END IF;', () => {
      const input = `CREATE PROCEDURE [__mj].[spUpdateUser]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [__mj].[User]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    IF @@ROWCOUNT = 0
        SELECT TOP 0 * FROM [__mj].[vwUsers] WHERE 1=0
    ELSE
        SELECT * FROM [__mj].[vwUsers] WHERE [ID] = @ID
END`;

      const result = convert(input);
      expect(result).toContain('IF NOT FOUND THEN');
      expect(result).toContain('RETURN;');
      expect(result).toContain('RETURN QUERY SELECT * FROM __mj."vwUsers" WHERE "ID" = p_ID;');
      expect(result).toContain('END IF;');
      expect(result).not.toContain('LIMIT 0');
      expect(result).not.toContain('WHERE 1=0');
      expect(result).not.toContain('_v_row_count');
      expect(result).toMatch(/WHERE\s+"ID"\s*=\s*p_ID;\s*\n\s*IF NOT FOUND THEN/);
    });

    it('should convert uncommented spDelete IF @@ROWCOUNT = 0 SELECT NULL AS [ID] ELSE SELECT @ID AS [ID] to IF NOT FOUND THEN ... END IF;', () => {
      const input = `CREATE PROCEDURE [__mj].[spDeleteUser]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM [__mj].[User] WHERE [ID] = @ID
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID]
    ELSE
        SELECT @ID AS [ID]
END`;

      const result = convert(input);
      expect(result).toContain('WHERE "ID" = p_ID;');
      expect(result).toContain('IF NOT FOUND THEN');
      expect(result).toContain('RETURN QUERY SELECT NULL::UUID AS "_result_id";');
      expect(result).toContain('RETURN QUERY SELECT p_ID::UUID AS "_result_id";');
      expect(result).toContain('END IF;');
      expect(result).not.toContain('_v_row_count');
    });

    it('should convert PRINT to RAISE NOTICE', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    PRINT 'Hello World'
END`;

      const result = convert(input);
      expect(result).toContain("RAISE NOTICE 'Hello World'");
    });

    it('should convert SCOPE_IDENTITY to lastval()', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @NewID int;
    SET @NewID = SCOPE_IDENTITY()
END`;

      const result = convert(input);
      expect(result).toContain('lastval()');
    });

    it('should convert NEWID to gen_random_uuid()', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @NewID uniqueidentifier;
    SET @NewID = NEWID()
END`;

      const result = convert(input);
      expect(result).toContain('gen_random_uuid()');
    });

    it('should convert N-prefix strings', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT N'Hello World'
END`;

      const result = convert(input);
      expect(result).toContain("'Hello World'");
      expect(result).not.toMatch(/N'/);
    });

    it('should convert CAST types in body', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    SELECT CAST(@ID AS UNIQUEIDENTIFIER)
END`;

      const result = convert(input);
      expect(result).toContain('AS UUID');
    });

    it('should convert LEN to LENGTH', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT LEN(@Name)
END`;

      const result = convert(input);
      expect(result).toContain('LENGTH(');
      expect(result).not.toContain('LEN(');
    });
  });

  describe('return type detection', () => {
    it('should detect RETURNS SETOF view', () => {
      const input = `CREATE PROCEDURE [__mj].[spGetUser]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    SELECT * FROM [__mj].[vwUsers] WHERE [ID] = @ID
END`;

      const result = convert(input);
      expect(result).toContain('RETURNS SETOF __mj."vwUsers"');
    });

    it('should detect RETURNS TABLE for delete proc', () => {
      const input = `CREATE PROCEDURE [__mj].[spDeleteUser]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM [__mj].[User] WHERE [ID] = @ID
    SELECT @ID AS [ID]
END`;

      const result = convert(input);
      expect(result).toContain('RETURNS TABLE("_result_id" UUID)');
    });

    it('should detect RETURNS VOID when no SELECT', () => {
      const input = `CREATE PROCEDURE [__mj].[spDoSomething]
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [__mj].[Config] SET [Value] = 'test'
END`;

      const result = convert(input);
      expect(result).toContain('RETURNS VOID');
    });
  });

  describe('function structure', () => {
    it('should wrap body in $$ dollar quoting', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT 1
END`;

      const result = convert(input);
      expect(result).toContain('$$');
      expect(result).toContain('$$ LANGUAGE plpgsql;');
    });

    it('should have proper DECLARE/BEGIN/END structure', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @X int;
    SET @X = 1
END`;

      const result = convert(input);
      expect(result).toContain('DECLARE');
      expect(result).toContain('BEGIN');
      expect(result).toMatch(/END\s*$/m);
    });
  });

  describe('edge cases', () => {
    it('should return SKIPPED comment for unparseable proc', () => {
      const input = `CREATE PROCEDURE someWeirdFormat
        that does not match any pattern`;

      const result = convert(input);
      expect(result).toContain('SKIPPED: procedure (auto-conversion not supported)');
    });

    it('should handle COLLATE removal in body', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT @Name COLLATE SQL_Latin1_General_CP1_CI_AS
END`;

      const result = convert(input);
      expect(result).not.toContain('COLLATE');
    });

    it('should emit function even when referenced view is defined in earlier migration', () => {
      // Previously we skipped these sprocs, but that silently left the database with
      // outdated signatures (e.g. v5.15 Prefill never regenerated spCreateAIModel,
      // so v5.23 Metadata_Sync crashed calling the 13-arg version). Now we emit
      // the sproc — the referenced view lives in the baseline or an earlier
      // migration and will exist by the time this one runs.
      const ctx = CreateConversionContext('tsql', 'postgres');
      // Do NOT add vwMissingView to ctx.CreatedViews
      const input = `CREATE PROCEDURE [__mj].[spCreateMissing]
    @Name nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[MissingTable] ([Name]) VALUES (@Name)
    SELECT * FROM [__mj].[vwMissingView] WHERE [ID] = SCOPE_IDENTITY()
END`;

      const result = rule.PostProcess!(input, input, ctx);
      expect(result).toContain('CREATE OR REPLACE FUNCTION');
      expect(result).toContain('vwMissingView');
      expect(result).not.toContain('-- SKIPPED');
    });

    it('should convert suser_sname() to current_user', () => {
      const input = `CREATE PROCEDURE [__mj].[spTest]
AS
BEGIN
    SET NOCOUNT ON;
    SELECT SUSER_SNAME()
END`;

      const result = convert(input);
      expect(result).toContain('current_user');
    });
  });

  // ─── Fix 18: DROP-overload guard before CREATE OR REPLACE FUNCTION ────
  //
  // PG dispatches functions by (name, ordered-arg-type-list). Without
  // dropping prior overloads, every regenerated sproc with a new param
  // accumulates as a duplicate overload (Bug 1 from Ian's v5.32 finding).
  // Every converted procedure must emit a DO-block iterating pg_proc to
  // drop all overloads of the function name BEFORE the CREATE OR REPLACE.
  describe('Fix 18: DROP-overload guard before CREATE OR REPLACE FUNCTION', () => {
    it('should emit a DO-block dropping all overloads of the function before the CREATE', () => {
      const input = `CREATE PROCEDURE [__mj].[spCreateUser]
    @FirstName nvarchar(100),
    @LastName nvarchar(100)
AS
BEGIN
    SET NOCOUNT ON;
    INSERT INTO [__mj].[User] ([FirstName], [LastName]) VALUES (@FirstName, @LastName)
    SELECT * FROM [__mj].[vwUsers] WHERE [ID] = SCOPE_IDENTITY()
END`;
      const result = convert(input);
      // The drop block must reference the function by name and run BEFORE
      // the CREATE OR REPLACE.
      expect(result).toContain(`proname = 'spCreateUser'`);
      expect(result).toContain(`pronamespace = '__mj'::regnamespace`);
      expect(result).toContain(`DROP FUNCTION IF EXISTS`);
      expect(result).toContain(`CASCADE`);
      // Order: DROP block must precede CREATE OR REPLACE
      const dropIdx = result.indexOf('DROP FUNCTION IF EXISTS');
      const createIdx = result.indexOf('CREATE OR REPLACE FUNCTION');
      expect(dropIdx).toBeGreaterThan(-1);
      expect(createIdx).toBeGreaterThan(dropIdx);
    });

    it('should drop overloads even for parameterless procedures (idempotent for first-time creates)', () => {
      const input = `CREATE PROCEDURE [__mj].[spCleanup]
AS
BEGIN
    DELETE FROM [__mj].[StaleRecords]
END`;
      const result = convert(input);
      // First-time creates also get the drop block — DROP IF EXISTS is harmless
      // when no prior overload exists, so emitting unconditionally keeps the
      // converter's output fully idempotent.
      expect(result).toContain(`proname = 'spCleanup'`);
    });

    it('should generate a unique drop block per procedure name', () => {
      const input1 = `CREATE PROCEDURE [__mj].[spOne] AS BEGIN SELECT 1 END`;
      const input2 = `CREATE PROCEDURE [__mj].[spTwo] AS BEGIN SELECT 2 END`;
      const result1 = convert(input1);
      const result2 = convert(input2);
      expect(result1).toContain(`proname = 'spOne'`);
      expect(result1).not.toContain(`proname = 'spTwo'`);
      expect(result2).toContain(`proname = 'spTwo'`);
      expect(result2).not.toContain(`proname = 'spOne'`);
    });
  });

  // ─── Fix 19: Named-arg PERFORM in spDelete bodies calling spUpdate ────
  //
  // T-SQL spDelete bodies use EXEC ... @Param = value (named args) when
  // calling other sprocs (e.g. cascade-delete chains calling spUpdate).
  // Previously the converter translated these to POSITIONAL PERFORM —
  // fragile across signature changes (Bug 2: when spUpdate gets a new
  // param inserted, the positional args bind to the wrong slots and PG
  // throws runtime type errors). Fix 19: emit named-arg PERFORM
  // (`p_x => value`) which survives parameter insertion.
  describe('Fix 19: named-arg PERFORM for cross-sproc EXEC calls', () => {
    it('should translate EXEC with named args to PERFORM with named args (=> syntax)', () => {
      const input = `CREATE PROCEDURE [__mj].[spDeleteUser]
    @ID UNIQUEIDENTIFIER
AS
BEGIN
    EXEC [__mj].[spUpdateUser] @ID = @ID, @IsActive = 0
    DELETE FROM [__mj].[User] WHERE [ID] = @ID
END`;
      const result = convert(input);
      // Named-arg PERFORM (`p_X => value`) — NOT positional
      expect(result).toContain('p_ID => p_ID');
      // User.IsActive is BOOLEAN, so the BIT literal becomes FALSE
      expect(result).toContain('p_IsActive => FALSE');
      // The bug pattern would have been positional `(p_ID, 0)` — verify
      // we don't emit that.
      expect(result).not.toMatch(/PERFORM\s+__mj\."spUpdateUser"\(p_ID,\s*0\)/);
    });

    it('should preserve named args even when value is a complex expression', () => {
      const input = `CREATE PROCEDURE [__mj].[spDeleteOrder]
    @OrderID UNIQUEIDENTIFIER
AS
BEGIN
    EXEC [__mj].[spUpdateOrder] @OrderID = @OrderID, @Status = 'Cancelled', @CancelledAt = GETUTCDATE()
END`;
      const result = convert(input);
      expect(result).toContain('p_OrderID => p_OrderID');
      expect(result).toContain(`p_Status => 'Cancelled'`);
      expect(result).toMatch(/p_CancelledAt\s*=>\s*(GETUTCDATE\(\)|NOW\(\)|CURRENT_TIMESTAMP)/);
    });

    it('should still handle EXEC with no params (parameterless call)', () => {
      const input = `CREATE PROCEDURE [__mj].[spRunCleanup]
AS
BEGIN
    EXEC [__mj].[spCleanupOrphans]
END`;
      const result = convert(input);
      expect(result).toContain(`PERFORM __mj."spCleanupOrphans"()`);
    });
  });

  // ─── Cascade EXEC calls into CRUD sprocs ────
  //
  // CodeGen's spDelete cascades call the child's spUpdate with `@FK_Clear = 1`.
  // On PostgreSQL the `_Clear` param is BOOLEAN and a wide child's spUpdate takes
  // a single `p_data JSONB` argument, so the call must fit either shape.
  describe('cascade EXEC calls into CRUD sprocs', () => {
    const cascadeInput = `CREATE PROCEDURE [__mj].[spDeleteConversationDetail]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @Notes_ID uniqueidentifier
    DECLARE @Notes_Note nvarchar(MAX)
    DECLARE @Notes_SourceConversationDetailID uniqueidentifier
    DECLARE cascade_update_Notes_cursor CURSOR FOR
        SELECT [ID], [Note], [SourceConversationDetailID]
        FROM [__mj].[AIAgentNote]
        WHERE [SourceConversationDetailID] = @ID

    OPEN cascade_update_Notes_cursor
    FETCH NEXT FROM cascade_update_Notes_cursor INTO @Notes_ID, @Notes_Note, @Notes_SourceConversationDetailID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @Notes_SourceConversationDetailID = NULL

        -- Call the update SP for the related entity
        EXEC [__mj].[spUpdateAIAgentNote] @ID = @Notes_ID, @Note = @Notes_Note, @SourceConversationDetailID_Clear = 1, @SourceConversationDetailID = @Notes_SourceConversationDetailID

        FETCH NEXT FROM cascade_update_Notes_cursor INTO @Notes_ID, @Notes_Note, @Notes_SourceConversationDetailID
    END

    CLOSE cascade_update_Notes_cursor
    DEALLOCATE cascade_update_Notes_cursor

    DELETE FROM [__mj].[ConversationDetail] WHERE [ID] = @ID
END`;

    it('passes a _Clear flag literal as BOOLEAN', () => {
      const result = convert(cascadeInput);
      expect(result).toContain('p_SourceConversationDetailID_Clear => TRUE');
      expect(result).not.toMatch(/_Clear\s*=>\s*1\b/);
    });

    it('calls the single-JSONB shape when the callee has it', () => {
      const result = convert(cascadeInput);
      expect(result).toContain(
        `IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace ` +
        `WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIAgentNote' ` +
        `AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype) THEN`,
      );
      const jsonArg = result.match(/PERFORM __mj\."spUpdateAIAgentNote"\(p_data := (jsonb_build_object\([\s\S]*?\))\);/);
      expect(jsonArg).not.toBeNull();
      expect(jsonArg![1]).toContain(`'SourceConversationDetailID', p_Notes_SourceConversationDetailID`);
      expect(jsonArg![1]).not.toContain('_Clear');
    });
  });

  describe('OUTPUT parameters set by SELECT assignment', () => {
    const outputInput = `CREATE PROC [__mj].[spGetAuthenticationDataByExternalSystemID]
	@IntegrationName NVARCHAR(100),
	@ExternalSystemID NVARCHAR(100),
	@AccessToken NVARCHAR(255)=NULL OUTPUT,
	@RefreshToken NVARCHAR(255)=NULL OUTPUT,
	@TokenExpirationDate DATETIME=NULL OUTPUT,
	@APIKey NVARCHAR(255)=NULL OUTPUT
AS

SET @IntegrationName = TRIM(@IntegrationName)
SET @ExternalSystemID = TRIM(@ExternalSystemID)

SELECT
	@AccessToken = ci.AccessToken,
	@RefreshToken = ci.RefreshToken,
	@TokenExpirationDate = ci.TokenExpirationDate,
	@APIKey = ci.APIKey
FROM
	__mj.CompanyIntegration ci
JOIN __mj.Integration i
	ON i.ID = ci.IntegrationID
WHERE
	i.Name = @IntegrationName
	AND ci.ExternalSystemID = @ExternalSystemID
	AND ci.IsActive = 1`;

    it('returns OUTPUT params as INOUT when the procedure returns no rows', () => {
      const result = convert(outputInput);
      expect(result).toContain('INOUT p_AccessToken VARCHAR(255) DEFAULT NULL');
      expect(result).toContain('INOUT p_APIKey VARCHAR(255) DEFAULT NULL');
      expect(result).not.toContain('RETURNS VOID');
    });

    it('assigns the selected values with SELECT ... INTO', () => {
      const result = convert(outputInput);
      expect(result).toContain('INTO p_AccessToken, p_RefreshToken, p_TokenExpirationDate, p_APIKey');
      expect(result).not.toMatch(/p_AccessToken\s*=\s*ci\./);
    });

    it('compares a known boolean column with TRUE, not 1', () => {
      const result = convert(outputInput);
      expect(result).toContain('ci."IsActive" = TRUE');
    });

    it('assigns a single variable on one line with SELECT ... INTO', () => {
      const result = convert(`CREATE PROCEDURE [__mj].[spCountOpenTasks]
    @UserID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @Count INT;
    SELECT @Count = COUNT(*) FROM [__mj].[Task] WHERE [UserID] = @UserID;
    UPDATE [__mj].[User] SET [Title] = CAST(@Count AS NVARCHAR(10)) WHERE [ID] = @UserID;
END`);
      expect(result).toContain('SELECT COUNT(*) INTO p_Count FROM __mj."Task"');
    });
  });
});

// Regression: V202611111351 — MJ 6.3's single-write spUpdate returns named columns from the BASE
// TABLE through an unbraced IF/ELSE with comment lines. The legacy path emitted `IF _v_row_count = 0`
// with no THEN, bare SELECTs and RETURNS SETOF RECORD, and PG refused to create the function.
describe('ProcedureToFunctionRule — single-write spUpdate', () => {
  const input = `CREATE PROCEDURE [__mj].[spUpdateWidget]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Notes_Clear bit = 0,
    @Notes nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [__mj].[Widget]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Notes] = CASE WHEN @Notes_Clear = 1 THEN NULL ELSE ISNULL(@Notes, [Notes]) END
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[Widget] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[Widget] WHERE [ID] = @ID
END`;

  it('declares a typed RETURNS TABLE matching native PG CodeGen', () => {
    const result = convert(input);
    expect(result).toContain('RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ) AS');
    expect(result).not.toContain('SETOF RECORD');
  });

  it('lets column references win over the RETURNS TABLE OUT variables', () => {
    const result = convert(input);
    expect(result).toMatch(/\$\$\n#variable_conflict use_column\n/);
  });

  it('emits a well-formed IF ... THEN ... END IF and a RETURN QUERY', () => {
    const result = convert(input);
    expect(result).toContain('IF _v_row_count = 0 THEN\n        RETURN;\n    END IF;');
    expect(result).toContain('RETURN QUERY SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM __mj."Widget" WHERE "ID" = p_ID;');
    expect(result).not.toMatch(/IF _v_row_count = 0\s*\n\s*--/);
    expect(result).not.toContain('LIMIT 0');
    expect(result).not.toContain('WHERE 1=0');
  });

  it('leaves a hand-written procedure that selects table columns on its old path', () => {
    const handWritten = `CREATE PROCEDURE [__mj].[spUpdateThing]
    @ID uniqueidentifier
AS
BEGIN
    UPDATE [__mj].[Thing] SET [Name] = 'x' WHERE [ID] = @ID
    IF @@ROWCOUNT = 0
        SELECT [ID] FROM [__mj].[Thing] WHERE [ID] = @ID
END`;
    const result = convert(handWritten);
    expect(result).not.toContain('#variable_conflict');
    expect(result).not.toContain('RETURNS TABLE("ID"');
  });
});

// Regression: V202611140845 — the single-write spUpdate written by hand, without CodeGen's
// `-- Check if the update was successful` marker, reached PG as `IF _v_row_count = 0` with no THEN,
// a bare SELECT and a stray `LIMIT 0`. (The view-returning shape of the unmarked block is covered by
// the `body conversion` test that expects IF NOT FOUND THEN.)
describe('ProcedureToFunctionRule — hand-written rowcount IF/ELSE', () => {
  it('converts an unmarked base-table IF @@ROWCOUNT = 0 ... ELSE ... block', () => {
    const input = `CREATE PROCEDURE [__mj].[spUpdateWidget]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [__mj].[Widget]
    SET
        [Name] = ISNULL(@Name, [Name])
    WHERE
        [ID] = @ID

    IF @@ROWCOUNT = 0
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[Widget] WHERE 1=0
    ELSE
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [__mj].[Widget] WHERE [ID] = @ID
END`;
    const result = convert(input);
    expect(result).toContain('GET DIAGNOSTICS _v_row_count = ROW_COUNT;');
    expect(result).toContain('IF _v_row_count = 0 THEN\n        RETURN;\n    END IF;');
    expect(result).toContain('RETURN QUERY SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM __mj."Widget" WHERE "ID" = p_ID;');
    expect(result).toContain('RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ) AS');
    expect(result).not.toContain('LIMIT 0');
    expect(result).not.toContain('WHERE 1=0');
  });
});

describe('ProcedureToFunctionRule — ReDoS resistance (#6479)', () => {
  // Catastrophic backtracking on a 55 KB input takes seconds, so 200 ms still catches it while
  // leaving room for shared CI runners, where a linear conversion has measured just over 50 ms.
  const MAX_CONVERT_MS = 200;

  it(`handles 55 KB+ crafted non-matching procedure inputs in under ${MAX_CONVERT_MS}ms each`, () => {
    const pad = ' '.repeat(55000);
    const wrap = (body: string, params = ''): string =>
      `CREATE PROCEDURE [__mj].[spAdversarial]${params ? `\n    ${params}` : ''}\nAS\nBEGIN\n${body}\nEND`;

    const cases: string[] = [
      // Unmatched header without AS (L81 / L87)
      `CREATE PROCEDURE [__mj].[spNoAs]${pad}!`,
      // Boolean parameter extraction (L385)
      wrap('    SELECT 1', `@Flag${pad}bit`),
      // Scalar DECLARE patterns (L439 / L463)
      wrap(`    DECLARE @X${pad}NVARCHAR(100) = ${pad}1`),
      // SET assignment (L479)
      wrap(`    SET @X = ${pad}1`),
      // TRY_CONVERT / CONVERT unmatched parens (L649 / L657)
      wrap(`    SELECT TRY_CONVERT(${pad}INT, @X\n    SELECT CONVERT(${pad}INT, @X`),
      // Semicolon-adding DELETE / UPDATE / WHERE / RETURN QUERY (L671 / L676 / L689 / L701 / L707)
      wrap(`    DELETE FROM [__mj].[T] WHERE [ID] = @X${pad}\n    UPDATE [__mj].[T] SET [A] = 1${pad}`),
      // Return-type view & AS [ID] detection (L756 / L778)
      wrap(`    SELECT ${'a, '.repeat(18500)}b`),
      wrap(`    SELECT ${pad}1`),
      // IF block conversion (L1174 / L1180)
      wrap(`    IF ${pad}1 = 1\n        SELECT 1`),
      // EXEC call conversion (L1382)
      wrap(`    EXEC [__mj].[spOther]${pad}`),
      // Base-table return select (L1453)
      wrap(`    IF @@ROWCOUNT = 0\n        SELECT TOP 0 [ID], [__mj_UpdatedAt] FROM [__mj].[T] WHERE 1=0\n    ELSE\n        SELECT [ID], [__mj_UpdatedAt] FROM [__mj].[T] WHERE [ID] = @ID${pad}`),
    ];

    for (const input of cases) {
      expect(input.length).toBeGreaterThan(50000);
      const start = performance.now();
      convert(input);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(MAX_CONVERT_MS);
    }
  });
});

describe('ProcedureToFunctionRule — multi-line CodeGen IF/ELSE/BEGIN and DML semicolons (#6479)', () => {
  it('converts multi-line CodeGen spCreateEntity IF/BEGIN/END/ELSE/BEGIN layout without stray BEGIN', () => {
    const input = `CREATE PROCEDURE [__mj].[spCreateEntity]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @AllowMultipleSubtypes bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [__mj].[Entity]
            (
                [ID],
                [Name],
                [AllowMultipleSubtypes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                ISNULL(@AllowMultipleSubtypes, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default
        INSERT INTO [__mj].[Entity]
            (
                [Name],
                [AllowMultipleSubtypes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                ISNULL(@AllowMultipleSubtypes, 0)
            )
    END
    -- return the new record from the base view
    SELECT * FROM [__mj].[vwEntities] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END`;

    const result = convert(input);
    expect(result).toContain('IF p_ID IS NOT NULL THEN');
    expect(result).not.toMatch(/IF p_ID IS NOT NULL\s*\n\s*BEGIN\b/i);
    expect(result).not.toMatch(/\bELSE\s*\n\s*BEGIN\b/i);
    expect(result).not.toMatch(/\bEND\s*\n\s*ELSE\b/i);
    expect(result).toContain('ELSE');
    expect(result).toContain('END IF;');
    // Both INSERT ... VALUES (...) statements must be terminated before ELSE / END IF
    expect(result).toMatch(/\);\s*\n\s*ELSE\b/);
    expect(result).toMatch(/\);\s*\n\s*END IF;/);
    expect(result).toContain('RETURN QUERY SELECT * FROM __mj."vwEntities" WHERE "ID" = p_ID;');
  });

  it('adds trailing semicolon after multi-line DELETE ... WHERE\\n"ID" = p_ID before GET DIAGNOSTICS (spDeleteEntity)', () => {
    const input = `CREATE PROCEDURE [__mj].[spDeleteEntity]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [__mj].[Entity]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END`;

    const result = convert(input);
    expect(result).toMatch(/WHERE\s*\n\s*"ID" = p_ID;\s*\n\s*\n\s*GET DIAGNOSTICS _v_row_count = ROW_COUNT;/);
    expect(result).toContain('IF _v_row_count = 0 THEN');
    expect(result).toContain('RETURN QUERY SELECT NULL::UUID AS "_result_id";');
    expect(result).toContain('RETURN QUERY SELECT p_ID::UUID AS "_result_id";');
  });

  it('handles multi-line ELSE IF ... BEGIN, same-line END ELSE BEGIN, and multi-line DML before IF/RETURN', () => {
    const input = `CREATE PROCEDURE [__mj].[spMultiBranch]
    @ID uniqueidentifier,
    @Mode int
AS
BEGIN
    SET NOCOUNT ON;

    IF @Mode = 1
    BEGIN
        UPDATE
            [__mj].[Entity]
        SET
            [Name] = 'A'
        WHERE
            [ID] = @ID
    END
    ELSE IF @Mode = 2
    BEGIN
        DELETE FROM
            [__mj].[Entity]
        WHERE
            [ID] = @ID
    END ELSE BEGIN
        UPDATE [__mj].[Entity]
        SET [Name] = 'C'
        WHERE [ID] = @ID
    END
END`;

    const result = convert(input);
    expect(result).toContain('IF p_Mode = 1 THEN');
    expect(result).toContain('ELSIF p_Mode = 2 THEN');
    expect(result).toContain('ELSE');
    expect(result).toContain('END IF;');
    expect(result).not.toMatch(/(?:IF|ELSIF|ELSE)[^\n]*\n\s*BEGIN\b/i);
    expect(result).not.toMatch(/\bELSE\s+BEGIN\b/i);
    expect(result).toMatch(/"ID" = p_ID;\s*\n\s*ELSIF p_Mode = 2 THEN/);
    expect(result).toMatch(/"ID" = p_ID;\s*\n\s*ELSE\b/);
    expect(result).toMatch(/WHERE "ID" = p_ID;\s*\n\s*END IF;/);
  });
});
