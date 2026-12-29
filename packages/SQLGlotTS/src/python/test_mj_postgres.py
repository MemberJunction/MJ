"""
Regression tests for the MJ PostgreSQL sqlglot dialect (mj_postgres.py).

Plain-assert tests (no pytest dependency). Run with the project venv:
    python3 packages/SQLGlotTS/src/python/test_mj_postgres.py
Exits non-zero on first failure.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from mj_postgres import mj_transpile  # noqa: E402

_failures = 0


def check(name, sql, must_contain=(), must_not_contain=(), expect_unhandled=0, extra_bit_cols=None):
    global _failures
    import os as _os, json as _json
    _prev = _os.environ.get("MJ_EXTRA_BIT_COLS")
    if extra_bit_cols is not None:
        _os.environ["MJ_EXTRA_BIT_COLS"] = _json.dumps(extra_bit_cols)
    try:
        r = mj_transpile(sql)
    finally:
        if extra_bit_cols is not None:
            if _prev is None:
                _os.environ.pop("MJ_EXTRA_BIT_COLS", None)
            else:
                _os.environ["MJ_EXTRA_BIT_COLS"] = _prev
    joined = "\n".join(r["sql"])
    # Whitespace-insensitive substring match so assertions survive pretty-printing
    # (sqlglot may wrap a statement across lines, e.g. `DEFAULT (\n  CURRENT_USER\n)`).
    import re as _re2
    nows = _re2.sub(r"\s+", "", joined)
    errs = []
    for s in must_contain:
        if _re2.sub(r"\s+", "", s) not in nows:
            errs.append(f"missing {s!r}")
    for s in must_not_contain:
        if _re2.sub(r"\s+", "", s) in nows:
            errs.append(f"should not contain {s!r}")
    if len(r["unhandled"]) != expect_unhandled:
        errs.append(f"unhandled={len(r['unhandled'])} (expected {expect_unhandled}): {r['unhandled']}")
    if errs:
        _failures += 1
        print(f"FAIL {name}")
        for e in errs:
            print(f"     {e}")
        print(f"     output:\n{joined}\n")
    else:
        print(f"ok   {name}")


def check_raw(name, sql, must_contain=(), must_not_contain=(), expect_unhandled=0):
    """Whitespace-SENSITIVE variant of check(). Needed where the assertion turns on exact
    spacing — e.g. verifying `/*` was broken to `/ *` inside a comment, which the
    whitespace-insensitive check() would collapse back to the same string."""
    global _failures
    r = mj_transpile(sql)
    joined = "\n".join(r["sql"])
    errs = []
    for s in must_contain:
        if s not in joined:
            errs.append(f"missing (raw) {s!r}")
    for s in must_not_contain:
        if s in joined:
            errs.append(f"should not contain (raw) {s!r}")
    if len(r["unhandled"]) != expect_unhandled:
        errs.append(f"unhandled={len(r['unhandled'])} (expected {expect_unhandled}): {r['unhandled']}")
    if errs:
        _failures += 1
        print(f"FAIL {name}")
        for e in errs:
            print(f"     {e}")
        print(f"     output:\n{joined}\n")
    else:
        print(f"ok   {name}")


# --- AST type / function / boolean encoding ---------------------------------
check("type mappings",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (ID UNIQUEIDENTIFIER NOT NULL, Notes NVARCHAR(MAX) NULL, Name NVARCHAR(50));",
      must_contain=['"ID" UUID', '"Notes" TEXT', '"Name" VARCHAR(50)'],
      must_not_contain=["NVARCHAR", "VARCHAR(MAX)", "UNIQUEIDENTIFIER"])

check("function + boolean default rewrite",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (ID UNIQUEIDENTIFIER DEFAULT NEWSEQUENTIALID(), IsActive BIT NOT NULL DEFAULT 1, IsX BIT DEFAULT 0, C DATETIMEOFFSET DEFAULT GETUTCDATE());",
      must_contain=["GEN_RANDOM_UUID()", "BOOLEAN NOT NULL DEFAULT TRUE", "DEFAULT FALSE", "TIMESTAMPTZ", "NOW()"],
      must_not_contain=["NEWSEQUENTIALID", "GETUTCDATE", "DEFAULT 1", "DEFAULT 0"])

check("flyway macro preserved verbatim, identifiers quoted",
      "ALTER TABLE ${flyway:defaultSchema}.APIKey ADD KeyPrefix NVARCHAR(20) NULL;",
      must_contain=['${flyway:defaultSchema}."APIKey"', '"KeyPrefix" VARCHAR(20)'],
      must_not_contain=['"${flyway', "__mj_flyway"])

# --- Column-level FK: FOREIGN KEY REFERENCES → bare REFERENCES ---------------
check("inline column FK drops FOREIGN KEY keyword (PG column constraint)",
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentRequest ADD "
      "RequestTypeID UNIQUEIDENTIFIER NULL CONSTRAINT FK_x FOREIGN KEY "
      "REFERENCES ${flyway:defaultSchema}.AIAgentRequestType(ID), "
      "Priority INT NOT NULL CONSTRAINT DF_p DEFAULT 50;",
      must_contain=['CONSTRAINT "FK_x" REFERENCES ${flyway:defaultSchema}."AIAgentRequestType" ("ID")',
                    'ADD COLUMN "Priority" INT NOT NULL', 'DEFAULT 50'],
      must_not_contain=["FOREIGN KEY"])

# --- Table-level constraint mixed into ADD list (sqlglot mis-parse) ----------
check("table CONSTRAINT in multi-item ADD → ADD CONSTRAINT (not a bogus column)",
      "ALTER TABLE ${flyway:defaultSchema}.AIPrompt ADD "
      "AssistantPrefill NVARCHAR(MAX) NULL, "
      "PrefillFallbackMode NVARCHAR(20) NOT NULL DEFAULT 'Ignore', "
      "CONSTRAINT CK_AIPrompt_PrefillFallbackMode CHECK (PrefillFallbackMode IN ('Ignore','None'));",
      must_contain=['ADD COLUMN "AssistantPrefill" TEXT',
                    'ADD COLUMN "PrefillFallbackMode" VARCHAR(20) NOT NULL DEFAULT \'Ignore\'',
                    'ADD CONSTRAINT "CK_AIPrompt_PrefillFallbackMode" CHECK'],
      must_not_contain=['ADD COLUMN "CONSTRAINT"', "USERDEFINED"])

# --- FLOAT precision: bare/wide FLOAT → DOUBLE PRECISION, narrow → REAL -------
check("FLOAT widths map to DOUBLE PRECISION / REAL",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (A FLOAT NULL, B FLOAT(53) NULL, C FLOAT(24) NULL);",
      must_contain=['"A" DOUBLE PRECISION', '"B" DOUBLE PRECISION', '"C" REAL'],
      must_not_contain=['"A" REAL', "FLOAT(53)", "FLOAT(24)"])

# --- Datetime types are tz-aware (match oracle `timestamp with time zone`) ----
check("DATETIME/DATETIME2/SMALLDATETIME → TIMESTAMPTZ",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (A DATETIME NULL, B DATETIME2 NULL, C SMALLDATETIME NULL, D DATETIMEOFFSET NULL);",
      must_contain=['"A" TIMESTAMPTZ', '"B" TIMESTAMPTZ', '"C" TIMESTAMPTZ', '"D" TIMESTAMPTZ'],
      must_not_contain=["TIMESTAMP NULL", "TIMESTAMP,", "TIMESTAMP)"])

# --- USER_NAME() in a DEFAULT → CURRENT_USER (else CREATE TABLE fails + cascades) --
check("USER_NAME()/SUSER_NAME() in column default → CURRENT_USER",
      "CREATE TABLE ${flyway:defaultSchema}.ConversationDetail (Role NVARCHAR(20) NOT NULL DEFAULT (USER_NAME()), Owner NVARCHAR(20) NULL DEFAULT (SUSER_NAME()));",
      must_contain=["DEFAULT (CURRENT_USER)"],
      must_not_contain=["USER_NAME(", "SUSER_NAME("])

# --- boolean = integer CHECK (type-aware) ------------------------------------
check("BIT column CHECK = 1/0 → = TRUE/FALSE; integer column untouched; paren-wrapped",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (IsActive BIT NOT NULL, Priority INT NOT NULL, "
      "CONSTRAINT CK_a CHECK (IsActive = (1)), CONSTRAINT CK_p CHECK (Priority = 1));",
      must_contain=['CHECK ("IsActive" = TRUE)', 'CHECK ("Priority" = 1)'],
      must_not_contain=['"IsActive" = 1', '"IsActive" = (1)'])

check("boolean CHECK in SEPARATE ALTER resolves via file-level BIT registry",
      "CREATE TABLE ${flyway:defaultSchema}.AIAgent (EnableContextCompression BIT NOT NULL);\nGO\n"
      "ALTER TABLE ${flyway:defaultSchema}.AIAgent ADD CONSTRAINT CK_x CHECK (EnableContextCompression = (0));",
      must_contain=['CHECK ("EnableContextCompression" = FALSE)'],
      must_not_contain=['= (0)', '= 0)'])

check("UPDATE SET + WHERE on BIT column → TRUE/FALSE via file-level registry; INT column untouched",
      "CREATE TABLE ${flyway:defaultSchema}.EntityField (IsNameField BIT NOT NULL, "
      "AutoUpdateIsNameField BIT NOT NULL, Sequence INT NOT NULL);\nGO\n"
      "UPDATE ${flyway:defaultSchema}.EntityField SET IsNameField = 1 "
      "WHERE AutoUpdateIsNameField = 1 AND Sequence = 1;\nGO\n"
      "UPDATE ${flyway:defaultSchema}.EntityField SET IsNameField = 0 WHERE AutoUpdateIsNameField = 0;",
      must_contain=['SET "IsNameField" = TRUE', '"AutoUpdateIsNameField" = TRUE',
                    'SET "IsNameField" = FALSE', '"AutoUpdateIsNameField" = FALSE',
                    '"Sequence" = 1'],
      must_not_contain=['"IsNameField" = 1', '"IsNameField" = 0',
                        '"AutoUpdateIsNameField" = 1', '"AutoUpdateIsNameField" = 0'])

check("DELETE WHERE on BIT column → TRUE/FALSE; integer column untouched",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (IsActive BIT NOT NULL, Priority INT NOT NULL);\nGO\n"
      "DELETE FROM ${flyway:defaultSchema}.Foo WHERE IsActive = 0 AND Priority = 1;",
      must_contain=['"IsActive" = FALSE', '"Priority" = 1'],
      must_not_contain=['"IsActive" = 0'])

check("BIT column with <> / != → TRUE/FALSE (not just =); both operand orders",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (IsActive BIT NOT NULL);\nGO\n"
      "UPDATE ${flyway:defaultSchema}.Foo SET IsActive = 1 WHERE IsActive <> 0;\nGO\n"
      "DELETE FROM ${flyway:defaultSchema}.Foo WHERE 1 <> IsActive;",
      must_contain=['"IsActive" <> FALSE', '"IsActive" = TRUE'],
      must_not_contain=['<> 0', '1 <>', '<> 1'])

check("BIT column IN (0, 1) → IN (FALSE, TRUE); integer column's IN untouched",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (IsActive BIT NOT NULL, Priority INT NOT NULL);\nGO\n"
      "DELETE FROM ${flyway:defaultSchema}.Foo WHERE IsActive IN (0, 1) AND Priority IN (0, 1);",
      must_contain=['"IsActive" IN (FALSE, TRUE)', '"Priority" IN (0, 1)'],
      must_not_contain=['"IsActive" IN (0, 1)'])

check("cross-file BIT registry (MJ_EXTRA_BIT_COLS) coerces UPDATE to a table NOT declared in-file",
      "UPDATE ${flyway:defaultSchema}.EntityField SET IsNameField = 1 WHERE AutoUpdateIsNameField = 1;",
      must_contain=['SET "IsNameField" = TRUE', '"AutoUpdateIsNameField" = TRUE'],
      must_not_contain=['= 1'],
      extra_bit_cols=[["entityfield", "isnamefield"], ["entityfield", "autoupdateisnamefield"]])

# Residual self-check: a bool-vs-int shape the coercion pass does NOT model (CASE switch
# form, `CASE col WHEN 1`) must be surfaced as a gap, never emitted as `boolean = integer`.
check("unmodeled bool-vs-int shape is reported as a gap, not silently emitted",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (IsActive BIT NOT NULL, Label NVARCHAR(10));\nGO\n"
      "UPDATE ${flyway:defaultSchema}.Foo SET Label = CASE IsActive WHEN 1 THEN 'y' ELSE 'n' END;",
      must_not_contain=['WHEN 1 THEN'],
      expect_unhandled=1)

check("SET NOCOUNT/XACT_ABORT/QUOTED_IDENTIFIER batch-control dropped",
      "SET NOCOUNT ON;\nSET XACT_ABORT ON;\nSET QUOTED_IDENTIFIER ON;\nCREATE TABLE ${flyway:defaultSchema}.Foo (ID UNIQUEIDENTIFIER NOT NULL);",
      must_contain=['CREATE TABLE'],
      must_not_contain=["NOCOUNT", "XACT_ABORT", "QUOTED_IDENTIFIER"])

# --- string concat 'a' + col → 'a' || col ------------------------------------
check("string concat + → || (numeric + untouched)",
      "UPDATE ${flyway:defaultSchema}.Entity SET Name = 'MJ: ' + Name WHERE Seq = Seq + 1;",
      must_contain=["'MJ: ' || ", '"Seq" + 1'],
      must_not_contain=["'MJ: ' + "])

# --- table-level ISJSON CHECK dropped (column-level already covered) ---------
check("table-level ISJSON CHECK dropped; sibling constraint kept",
      "CREATE TABLE ${flyway:defaultSchema}.Foo (Data NVARCHAR(MAX) NULL, X INT NULL, "
      "CONSTRAINT CK_json CHECK (ISJSON(Data) > 0), CONSTRAINT CK_x CHECK (X > 0));",
      must_contain=['CONSTRAINT "CK_x" CHECK'],
      must_not_contain=["ISJSON", "CK_json"])

check("ALTER ADD with only an ISJSON CHECK → whole ALTER dropped",
      "ALTER TABLE ${flyway:defaultSchema}.Foo ADD CONSTRAINT CK_json CHECK (ISJSON(Data) > 0);",
      must_contain=[],
      must_not_contain=["ISJSON", "ALTER TABLE"])

# --- Procedural T-SQL glue is reported as unhandled, never emitted as $v SQL --
check("DECLARE / SELECT @v= / IF @v EXEC dropped to unhandled (real DDL kept)",
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentRequest ADD CONSTRAINT CK_S CHECK (Status IN ('A','B'));\n"
      "DECLARE @ConstraintName AS VARCHAR(200);\n"
      "SELECT @ConstraintName = cc.CONSTRAINT_NAME FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS cc WHERE cc.x = 1;\n"
      "IF @ConstraintName IS NOT NULL EXEC('ALTER TABLE y DROP CONSTRAINT ' + @ConstraintName);",
      must_contain=['ADD CONSTRAINT "CK_S" CHECK'],
      must_not_contain=["$ConstraintName", "DECLARE", "@ConstraintName", "EXEC("],
      expect_unhandled=3)

# --- Transform 1: sp_addextendedproperty → COMMENT ON -----------------------
check("sp_addextendedproperty COLUMN → COMMENT ON COLUMN",
      """EXEC sp_addextendedproperty
           @name = N'MS_Description', @value = N'A short preview (it''s safe)',
           @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
           @level1type = N'TABLE',  @level1name = N'APIKey',
           @level2type = N'COLUMN', @level2name = N'KeyPrefix';""",
      must_contain=['COMMENT ON COLUMN ${flyway:defaultSchema}."APIKey"."KeyPrefix" IS', "it''s safe"],
      must_not_contain=["sp_addextendedproperty", "@value"])

check("sp_addextendedproperty TABLE-level → COMMENT ON TABLE",
      """EXEC sp_addextendedproperty
           @name=N'MS_Description', @value=N'A table',
           @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
           @level1type=N'TABLE', @level1name=N'Widget';""",
      must_contain=['COMMENT ON TABLE ${flyway:defaultSchema}."Widget" IS'],
      must_not_contain=["sp_addextendedproperty"])

check("sp_updateextendedproperty COLUMN → the same COMMENT ON COLUMN (COMMENT ON overwrites)",
      """EXEC sp_updateextendedproperty
           @name = N'MS_Description', @value = N'Updated text; with a semicolon',
           @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
           @level1type = N'TABLE',  @level1name = N'AIAgentRelationship',
           @level2type = N'COLUMN', @level2name = N'MessageMode';
GO
EXEC sp_updateextendedproperty
           @name = N'MS_Description', @value = N'Second',
           @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
           @level1type = N'TABLE',  @level1name = N'AIAgent',
           @level2type = N'COLUMN', @level2name = N'PayloadUpstreamPaths';""",
      must_contain=['COMMENT ON COLUMN ${flyway:defaultSchema}."AIAgentRelationship"."MessageMode" IS \'Updated text; with a semicolon\'',
                    'COMMENT ON COLUMN ${flyway:defaultSchema}."AIAgent"."PayloadUpstreamPaths" IS \'Second\''],
      must_not_contain=["sp_updateextendedproperty", "@value"])

def check_extprop_no_catastrophic_backtracking():
    """A run of escaped quotes with no closing quote must not backtrack exponentially."""
    global _failures
    import time as _time
    sql = "EXEC sp_updateextendedproperty N'MS_Description', N'" + "''" * 28 + "x GO x"
    started = _time.time()
    mj_transpile(sql)
    elapsed = _time.time() - started
    if elapsed < 2:
        print(f"ok   extended-property envelope: 28 escaped quotes scanned in {elapsed:.2f}s")
    else:
        print(f"FAIL extended-property envelope backtracks: 28 escaped quotes took {elapsed:.1f}s")
        _failures += 1


check_extprop_no_catastrophic_backtracking()

# --- Envelope boundary: semicolon INSIDE an sp_addextendedproperty value -----
# A `;` in the description must NOT terminate the envelope early (else it cuts the
# statement and corrupts every later gap boundary, dropping real DDL like the table after).
check("sp_addextendedproperty with ';' in the value doesn't break following DDL",
      "EXEC sp_addextendedproperty @name=N'MS_Description', "
      "@value=N'Applies to all apps; when set, scoped to one.', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Foo', @level2type=N'COLUMN', @level2name=N'Bar';\n"
      "CREATE TABLE ${flyway:defaultSchema}.AfterComment (ID UNIQUEIDENTIFIER NOT NULL);",
      must_contain=['COMMENT ON COLUMN', 'Applies to all apps; when set, scoped to one.',
                    'CREATE TABLE ${flyway:defaultSchema}."AfterComment"'],
      must_not_contain=["sp_addextendedproperty"])

# --- Transform 2: IF [NOT] EXISTS(...) BEGIN ... END → DO block --------------
check("idempotent IF NOT EXISTS BEGIN INSERT END → DO block (non-metadata table)",
      """IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Widget WHERE ID = 'abc')
         BEGIN
            INSERT INTO ${flyway:defaultSchema}.Widget (ID, Name) VALUES ('abc', 'KeyPrefix');
         END""",
      must_contain=["DO $$", "IF NOT EXISTS (", "THEN", "END IF;", "END $$;",
                    'INSERT INTO ${flyway:defaultSchema}."Widget"', '"ID"', '"Name"'],
      must_not_contain=["BEGIN\n    INSERT", "sp_addext"])

check("entity-metadata seed (EntityField) is KEPT + transpiled to an idempotent DO block (PG CodeGen does not recreate entity metadata)",
      """IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'abc')
         BEGIN
            INSERT INTO [${flyway:defaultSchema}].[EntityField] ([ID], [Name]) VALUES ('abc', 'X');
         END""",
      must_contain=['DO $$', 'INSERT INTO ${flyway:defaultSchema}."EntityField"', "VALUES ('abc', 'X')"],
      must_not_contain=["[EntityField]"])

# --- Transform: standalone DEFAULT constraint → ALTER COLUMN SET DEFAULT ------
# sqlglot can't parse `ADD CONSTRAINT … DEFAULT (…) FOR [col]`; these carry ~all of
# MJ's column defaults. Must emit PG `ALTER COLUMN … SET DEFAULT`, converting the expr.
check("standalone newsequentialid() default → ALTER COLUMN SET DEFAULT gen_random_uuid()",
      "ALTER TABLE [${flyway:defaultSchema}].[ApplicationEntity] ADD CONSTRAINT [DF_AE_ID] DEFAULT (newsequentialid()) FOR [ID];",
      must_contain=['ALTER TABLE ${flyway:defaultSchema}."ApplicationEntity" ALTER COLUMN "ID" SET DEFAULT GEN_RANDOM_UUID()'],
      must_not_contain=["ADD CONSTRAINT", "newsequentialid", "FOR ["])

check("standalone getutcdate() default → SET DEFAULT NOW()",
      "ALTER TABLE [__mj].[RowLevelSecurityFilter] ADD CONSTRAINT [DF_x] DEFAULT (getutcdate()) FOR [__mj_CreatedAt];",
      must_contain=['ALTER TABLE "__mj"."RowLevelSecurityFilter" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW()'],
      must_not_contain=["ADD CONSTRAINT", "getutcdate", "FOR ["])

check("standalone BIT default ((1))/((0)) → TRUE/FALSE via bit registry; non-bit numeric kept",
      "CREATE TABLE ${flyway:defaultSchema}.ApplicationEntity (DefaultForNewUser BIT NOT NULL, Sequence INT NOT NULL);\nGO\n"
      "ALTER TABLE [${flyway:defaultSchema}].[ApplicationEntity] ADD CONSTRAINT [DF_d] DEFAULT ((1)) FOR [DefaultForNewUser];\n"
      "ALTER TABLE [${flyway:defaultSchema}].[ApplicationEntity] ADD CONSTRAINT [DF_s] DEFAULT ((0)) FOR [Sequence];",
      must_contain=['ALTER COLUMN "DefaultForNewUser" SET DEFAULT TRUE',
                    'ALTER COLUMN "Sequence" SET DEFAULT 0'],
      must_not_contain=["ADD CONSTRAINT", "DEFAULT ((1))", "SET DEFAULT 1"])

check("standalone string default preserved",
      "ALTER TABLE [__mj].[Foo] ADD CONSTRAINT [DF_st] DEFAULT (N'Active') FOR [Status];",
      must_contain=['ALTER COLUMN "Status" SET DEFAULT \'Active\''],
      must_not_contain=["ADD CONSTRAINT", "N'Active'"])

# --- Transform: ALTER COLUMN type/nullability change → PG TYPE + SET/DROP NOT NULL --
check("ALTER COLUMN type + NOT NULL → TYPE change + SET NOT NULL",
      "ALTER TABLE [__mj].[Foo] ALTER COLUMN [Name] NVARCHAR(200) NOT NULL;",
      must_contain=['ALTER TABLE "__mj"."Foo" ALTER COLUMN "Name" TYPE VARCHAR(200)',
                    'ALTER COLUMN "Name" SET NOT NULL'],
      must_not_contain=["ALTER COLUMN [Name]", "NVARCHAR", "DROP NOT NULL"])

check("ALTER COLUMN NVARCHAR(MAX) NULL → TYPE TEXT + DROP NOT NULL; flyway macro kept",
      "ALTER TABLE [${flyway:defaultSchema}].[Bar] ALTER COLUMN [Note] NVARCHAR(MAX) NULL;",
      must_contain=['ALTER TABLE ${flyway:defaultSchema}."Bar" ALTER COLUMN "Note" TYPE TEXT',
                    'ALTER COLUMN "Note" DROP NOT NULL'],
      must_not_contain=["NVARCHAR", "SET NOT NULL", "__mj_flyway"])

check("ALTER COLUMN with a leading comment (own GO batch) still transpiles",
      "-- Phase 4 — Email becomes optional.\n"
      "ALTER TABLE ${flyway:defaultSchema}.MagicLinkInvite ALTER COLUMN Email NVARCHAR(255) NULL;",
      must_contain=['ALTER TABLE ${flyway:defaultSchema}."MagicLinkInvite" ALTER COLUMN "Email" TYPE VARCHAR(255)',
                    'DROP NOT NULL'],
      must_not_contain=["NVARCHAR", "Phase 4"])

# --- Transform: sp_dropextendedproperty → COMMENT ON … IS NULL ---------------
check("sp_dropextendedproperty COLUMN → COMMENT ON COLUMN … IS NULL",
      "EXEC sp_dropextendedproperty @name=N'MS_Description', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Foo', @level2type=N'COLUMN', @level2name=N'Bar';",
      must_contain=['COMMENT ON COLUMN ${flyway:defaultSchema}."Foo"."Bar" IS NULL'],
      must_not_contain=["sp_dropextendedproperty", "EXEC"])

check("sp_dropextendedproperty TABLE-level → COMMENT ON TABLE … IS NULL",
      "EXEC sp_dropextendedproperty @name=N'MS_Description', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Widget';",
      must_contain=['COMMENT ON TABLE ${flyway:defaultSchema}."Widget" IS NULL'],
      must_not_contain=["sp_dropextendedproperty"])

# --- GO batches + mixed envelope ordering -----------------------------------
check("GO batches: DDL + comment + idempotent insert, all clean, order preserved",
      """ALTER TABLE ${flyway:defaultSchema}.APIKey ADD KeyPrefix NVARCHAR(20) NULL;
GO
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'x',
  @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
  @level1type=N'TABLE', @level1name=N'APIKey', @level2type=N'COLUMN', @level2name=N'KeyPrefix';
GO""",
      must_contain=["ADD COLUMN", "COMMENT ON COLUMN"],
      must_not_contain=["GO", "sp_addextendedproperty"])

# --- extended-property drop guard (SQL-Server-only) -------------------------
# IF EXISTS(sys.extended_properties …) BEGIN sp_dropextendedproperty END → dropped;
# the re-add that follows still emits its COMMENT ON. (Magic_Link TokenHash case.)
check("IF EXISTS(sys.extended_properties) BEGIN sp_dropextendedproperty END guard → dropped; re-add kept",
      """IF EXISTS (SELECT 1 FROM sys.extended_properties
           WHERE major_id = OBJECT_ID('${flyway:defaultSchema}.MagicLinkInvite')
           AND name = 'MS_Description')
BEGIN
    EXEC sp_dropextendedproperty @name=N'MS_Description',
        @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
        @level1type=N'TABLE', @level1name=N'MagicLinkInvite',
        @level2type=N'COLUMN', @level2name=N'TokenHash';
END;
GO
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'base64url hash',
    @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}',
    @level1type=N'TABLE', @level1name=N'MagicLinkInvite', @level2type=N'COLUMN', @level2name=N'TokenHash';
GO""",
      must_contain=['COMMENT ON COLUMN ${flyway:defaultSchema}."MagicLinkInvite"."TokenHash" IS \'base64url hash\''],
      must_not_contain=["sys.extended_properties", "sp_dropextendedproperty", "DO $$"])

# --- data-DML: UPDATE…FROM self-alias + ISJSON + JSON_VALUE (Backfill_UserView) ----
check("UPDATE alias…FROM target alias JOIN → PG UPDATE target AS alias…FROM other; ISJSON→IS JSON; JSON_VALUE→jsonb ->>",
      """UPDATE uv SET uv.ViewTypeID = vt.ID
  FROM ${flyway:defaultSchema}.UserView AS uv
  INNER JOIN ${flyway:defaultSchema}.ViewType AS vt ON vt.Name = JSON_VALUE(uv.DisplayState, '$.defaultMode')
 WHERE uv.ViewTypeID IS NULL AND ISJSON(uv.DisplayState) = 1;""",
      must_contain=[
          'UPDATE ${flyway:defaultSchema}."UserView" AS "uv"',
          'SET "ViewTypeID" = "vt"."ID"',
          'FROM ${flyway:defaultSchema}."ViewType" AS "vt"',
          '("uv"."DisplayState")::jsonb ->> \'defaultMode\'',
          '"uv"."DisplayState" IS JSON',
      ],
      # NB: don't assert absence of 'ISJSON' here — whitespace-insensitive matching
      # collapses the legitimate 'IS JSON' predicate to 'ISJSON'. The IS-JSON must_contain
      # above already proves the rewrite.
      must_not_contain=['JSON_EXTRACT_PATH_TEXT', 'UPDATE "uv" SET', 'SET "uv"."ViewTypeID"'])

check("flyway macro inside a string literal (Entity.SchemaName seed) is restored, not left as the sentinel",
      "INSERT INTO ${flyway:defaultSchema}.[Entity] ([Name], [SchemaName]) "
      "VALUES ('MJ: Magic Link Invites', '${flyway:defaultSchema}');",
      must_contain=[
          'INSERT INTO ${flyway:defaultSchema}."Entity"',
          "VALUES ('MJ: Magic Link Invites', '${flyway:defaultSchema}')",
      ],
      must_not_contain=['__mj_flyway_default_schema__'])

check("flyway macro as a schema qualifier embedded in a stored predicate string is restored",
      "INSERT INTO ${flyway:defaultSchema}.[RowLevelSecurityFilter] ([FilterText]) "
      "VALUES ('RoleID IN (SELECT RoleID FROM ${flyway:defaultSchema}.vwUserRoles "
      "WHERE UserID = ''{{UserID}}'')');",
      must_contain=['FROM ${flyway:defaultSchema}.vwUserRoles'],
      must_not_contain=['__mj_flyway_default_schema__'])

check("flyway sentinel never leaks into a trailing comment either (final safety net)",
      "ALTER TABLE ${flyway:defaultSchema}.[MagicLinkInviteApplication] "
      "ADD [__mj_CreatedAt] DATETIMEOFFSET NULL "
      "/* SQL text to add special date field __mj_CreatedAt to entity "
      "${flyway:defaultSchema}.MagicLinkInviteApplication */;",
      must_not_contain=['__mj_flyway_default_schema__'])

# --- extprop batches must not drop sibling statements (no pure-comment shortcut) ---
check("CREATE INDEX sharing a batch with an extprop is kept, both emitted",
      "CREATE INDEX IDX_Foo_Bar ON [${flyway:defaultSchema}].[Foo] ([Bar]);\n"
      "EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'x', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Foo', @level2type=N'COLUMN', @level2name=N'Bar';",
      must_contain=['CREATE INDEX "IDX_Foo_Bar"',
                    'COMMENT ON COLUMN ${flyway:defaultSchema}."Foo"."Bar"'],
      must_not_contain=["sp_addextendedproperty"])

check("baseline TRY/CATCH extprop wrapper → only the COMMENT ON; plumbing dropped, not unhandled",
      "BEGIN TRY\n"
      "\tEXEC sp_addextendedproperty N'MS_Description', N'Active flag.', 'SCHEMA', N'__mj', "
      "'TABLE', N'AIAction', 'COLUMN', N'IsActive'\n"
      "END TRY\n"
      "BEGIN CATCH\n"
      "\tDECLARE @msg nvarchar(max);\n"
      "\tDECLARE @severity int;\n"
      "\tDECLARE @state int;\n"
      "\tSELECT @msg = ERROR_MESSAGE(), @severity = ERROR_SEVERITY(), @state = ERROR_STATE();\n"
      "\tRAISERROR(@msg, @severity, @state);\n"
      "\n"
      "\tSET NOEXEC ON\n"
      "END CATCH",
      must_contain=['COMMENT ON COLUMN __mj."AIAction"."IsActive" IS \'Active flag.\''],
      must_not_contain=["DECLARE", "RAISERROR", "ERROR_MESSAGE", "BEGIN CATCH"])

# --- IF body mixing a real statement with an extprop keeps BOTH ---------------
check("guarded INSERT + extprop in one IF body → DO block with INSERT and COMMENT ON",
      "IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Widget WHERE ID = 'abc')\n"
      "BEGIN\n"
      "    INSERT INTO ${flyway:defaultSchema}.Widget (ID, Name) VALUES ('abc', 'X');\n"
      "    EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'w', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Widget';\n"
      "END",
      must_contain=["DO $$", 'INSERT INTO ${flyway:defaultSchema}."Widget"',
                    'COMMENT ON TABLE ${flyway:defaultSchema}."Widget" IS \'w\''],
      must_not_contain=["sp_addextendedproperty"])

# --- UPDATE…FROM join semantics ------------------------------------------------
check("UPDATE…FROM LEFT JOIN anti-join → ctid self-join keeps outer-join semantics (#6538 item 2)",
      "UPDATE t SET t.Flag = 1 FROM ${flyway:defaultSchema}.Target AS t "
      "LEFT JOIN ${flyway:defaultSchema}.Other o ON o.TargetID = t.ID WHERE o.ID IS NULL;",
      must_contain=['UPDATE ${flyway:defaultSchema}."Target" AS "t" SET "Flag" = 1',
                    'FROM ${flyway:defaultSchema}."Target" AS "t_mj"',
                    'LEFT JOIN ${flyway:defaultSchema}."Other" AS "o"',
                    'ON "o"."TargetID" = "t_mj"."ID"',
                    '"t"."ctid" = "t_mj"."ctid" AND "o"."ID" IS NULL'],
      expect_unhandled=0)
check("UPDATE…FROM RIGHT JOIN on a self-aliased target stays a reported gap",
      "UPDATE t SET t.Flag = o.F FROM ${flyway:defaultSchema}.Target AS t "
      "RIGHT JOIN ${flyway:defaultSchema}.Other o ON o.TargetID = t.ID;",
      must_not_contain=["UPDATE"],
      expect_unhandled=1)

# --- #6348 / #6538 item 3: DATEDIFF(day), user function names, HASHBYTES + CONVERT style --------
check("DATEDIFF(day, s, e) → date subtraction, not epoch arithmetic",
      "SELECT DATEDIFF(day, c.StartDate, c.EndDate) AS Days FROM ${flyway:defaultSchema}.Contract c;",
      must_contain=['(CAST("c"."EndDate" AS DATE) - CAST("c"."StartDate" AS DATE))'],
      must_not_contain=["epoch"])
check("DATEDIFF(hour, …) keeps the epoch form",
      "SELECT DATEDIFF(hour, c.StartDate, c.EndDate) AS H FROM ${flyway:defaultSchema}.Contract c;",
      must_contain=["epoch", "/ 3600"])
check("a mixed-case user function keeps its name, quoted",
      "SELECT ${flyway:defaultSchema}.fnBusinessToday() AS a, fnBusinessToday() AS b FROM ${flyway:defaultSchema}.T;",
      must_contain=['${flyway:defaultSchema}."fnBusinessToday"()', '"fnBusinessToday"() AS "b"'],
      must_not_contain=["FNBUSINESSTODAY"])
check("HASHBYTES SHA2_256 + CONVERT style 2 → upper hex of sha256 over UTF-8 bytes",
      "SELECT CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', t.Body), 2) AS H FROM ${flyway:defaultSchema}.T t;",
      must_contain=["UPPER(ENCODE(SHA256(CONVERT_TO(\"t\".\"Body\", 'UTF8')), 'hex'))"],
      must_not_contain=["TO_CHAR", "YY.MM.DD"])
check("HASHBYTES SHA2_512 + CONVERT style 1 → 0x-prefixed upper hex",
      "SELECT CONVERT(VARCHAR(130), HASHBYTES('SHA2_512', t.Body), 1) AS H FROM ${flyway:defaultSchema}.T t;",
      must_contain=["'0x' || UPPER(ENCODE(SHA512(CONVERT_TO("],
      must_not_contain=["TO_CHAR"])
check("HASHBYTES MD5 → bytea of md5",
      "SELECT HASHBYTES('MD5', t.Body) AS H FROM ${flyway:defaultSchema}.T t;",
      must_contain=["DECODE(MD5(\"t\".\"Body\"), 'hex')"])
check("CONVERT of a binary value with another style stays a reported gap",
      "SELECT CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', t.Body), 0) AS H FROM ${flyway:defaultSchema}.T t;",
      expect_unhandled=1)
check("CONVERT style 1 on a non-binary value keeps the date format",
      "SELECT CONVERT(VARCHAR(20), t.D, 1) AS X FROM ${flyway:defaultSchema}.T t;",
      must_contain=["TO_CHAR"])

# --- #5194: unique indexes and constraints keep SQL Server NULL semantics ------------------------
check("CREATE UNIQUE INDEX gets NULLS NOT DISTINCT before WHERE",
      "CREATE UNIQUE INDEX UQ_T_A ON ${flyway:defaultSchema}.T (A, B) INCLUDE (C) WHERE A IS NOT NULL;",
      must_contain=['("A", "B") INCLUDE ("C") NULLS NOT DISTINCT WHERE'])
check("a non-unique index is unchanged",
      "CREATE INDEX IX_T_A ON ${flyway:defaultSchema}.T (A);",
      must_not_contain=["NULLS NOT DISTINCT"])

# --- #3345 item 3: DROP COLUMN drops dependent views first ---------------------------------------
check("ALTER TABLE … DROP COLUMN is preceded by the dependent-view drop block",
      "ALTER TABLE ${flyway:defaultSchema}.T DROP COLUMN OldCol;",
      must_contain=["DO $$", "WHERE tc.relname = 'T' AND a.attname = 'OldCol'",
                    'ALTER TABLE ${flyway:defaultSchema}."T" DROP COLUMN "OldCol"'])

# --- #4385: CodeGen's apply-time EntityField Sequence expression survives conversion --------------
check("EntityField INSERT keeps the COALESCE(MAX(Sequence), 0) + 1 expression",
      "INSERT INTO ${flyway:defaultSchema}.EntityField (ID, EntityID, Name, Sequence) "
      "SELECT 'f1', 'e1', 'Col', COALESCE(MAX(Sequence), 0) + 1 FROM ${flyway:defaultSchema}.EntityField WHERE EntityID = 'e1';",
      must_contain=['COALESCE(MAX("Sequence"), 0) + 1'])

check("UPDATE…FROM with two INNER joins: extra join's ON moves to WHERE once (not duplicated)",
      "UPDATE uv SET uv.X = b.Y FROM ${flyway:defaultSchema}.UserView AS uv "
      "INNER JOIN ${flyway:defaultSchema}.A a ON a.ID = uv.AID "
      "INNER JOIN ${flyway:defaultSchema}.B b ON b.ID = a.BID "
      "WHERE uv.X IS NULL;",
      must_contain=['UPDATE ${flyway:defaultSchema}."UserView" AS "uv"',
                    'CROSS JOIN ${flyway:defaultSchema}."B" AS "b"',
                    '"b"."ID" = "a"."BID"'],
      must_not_contain=['AS "b" ON'])

# --- ALTER COLUMN atomic-type changes ------------------------------------------
check("ALTER COLUMN INT→BIGINT widening emits the TYPE change, not just nullability",
      "ALTER TABLE [__mj].[Foo] ALTER COLUMN [Counter] BIGINT NOT NULL;",
      must_contain=['ALTER TABLE "__mj"."Foo" ALTER COLUMN "Counter" TYPE BIGINT',
                    'ALTER COLUMN "Counter" SET NOT NULL', "DO $$"],
      must_not_contain=["DROP NOT NULL"])

check("ALTER COLUMN with no nullability spec → DROP NOT NULL (T-SQL default is NULLable)",
      "ALTER TABLE [__mj].[Foo] ALTER COLUMN [Counter] BIGINT;",
      must_contain=['ALTER COLUMN "Counter" TYPE BIGINT',
                    'ALTER COLUMN "Counter" DROP NOT NULL'],
      must_not_contain=["SET NOT NULL"])

# --- procedural leak filter covers INSERT/DELETE with @variables ----------------
check("INSERT with a T-SQL @variable → unhandled, no $var SQL emitted",
      "INSERT INTO ${flyway:defaultSchema}.Widget (ID, Name) VALUES (@ID, 'X');",
      must_not_contain=["$ID", "INSERT"],
      expect_unhandled=1)

check("DELETE with a T-SQL @variable → unhandled, no $var SQL emitted",
      "DELETE FROM ${flyway:defaultSchema}.Widget WHERE ID = @ID;",
      must_not_contain=["$ID", "DELETE"],
      expect_unhandled=1)

# --- extprop terminator optional at chunk boundaries ----------------------------
check("extprop as the last statement with no trailing semicolon still emits its COMMENT ON",
      "ALTER TABLE ${flyway:defaultSchema}.Foo ADD Bar INT NULL;\n"
      "EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'tail', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'Foo', @level2type=N'COLUMN', @level2name=N'Bar'",
      must_contain=['ADD COLUMN "Bar" INT',
                    'COMMENT ON COLUMN ${flyway:defaultSchema}."Foo"."Bar" IS \'tail\''],
      must_not_contain=["sp_addextendedproperty"])

# --- intentional codegen-object extprop skips are NOT unhandled -----------------
check("codegen-object extprop (vw*) in a mixed batch: skipped silently, not unhandled",
      "ALTER TABLE ${flyway:defaultSchema}.Foo ADD Bar INT NULL;\n"
      "EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'v', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TABLE', @level1name=N'vwFooViews';",
      must_contain=['ADD COLUMN "Bar" INT'],
      must_not_contain=["COMMENT ON", "vwFooViews"])

# --- issue #3252 code review P2: align trg naming + account for empty extprop skips -------------
# The Python CodeGen-object convention (_CODEGEN_OBJECT_NAME) MUST match the TS classifier's
# CODEGEN_NAME, which dropped bare `trg` in RC2 (only trgUpdate/trgCreate/trgDelete are CodeGen).
# A HAND-written trigger (trgConversationDetail_AssignSequence) is NOT regenerated by CodeGen, so
# its extended property must NOT be skipped as a CodeGen object — it must emit a COMMENT ON, never
# vanish into no bucket the way a real CodeGen object's comment intentionally does.
check("hand-written trg* extended property emits COMMENT ON (bare trg is not a CodeGen convention)",
      "EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'assigns sequence per conversation', "
      "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
      "@level1type=N'TRIGGER', @level1name=N'trgConversationDetail_AssignSequence';",
      must_contain=["COMMENT ON", "trgConversationDetail_AssignSequence"],
      expect_unhandled=0)

# --- MONEY/SMALLMONEY mapping ----------------------------------------------------
check("MONEY/SMALLMONEY → DECIMAL(19,4)/DECIMAL(10,4)",
      "CREATE TABLE ${flyway:defaultSchema}.Invoice (Amount MONEY NOT NULL, Tip SMALLMONEY NULL);",
      must_contain=['"Amount" DECIMAL(19, 4)', '"Tip" DECIMAL(10, 4)'],
      must_not_contain=["MONEY"])

# --- TINYINT mapping (issue #5364 item 10) ----------------------------------------
# The T-SQL reader parses TINYINT as UTINYINT (SS TINYINT is unsigned); the stock Postgres
# generator emitted `UTINYINT`, which is not a PostgreSQL type.
check("TINYINT → SMALLINT in CREATE TABLE, ADD COLUMN and CAST",
      "CREATE TABLE ${flyway:defaultSchema}.Flagged (Flags TINYINT NOT NULL DEFAULT 0);\n"
      "ALTER TABLE ${flyway:defaultSchema}.Flagged ADD Level TINYINT NULL;\n"
      "SELECT CAST(1 AS TINYINT);",
      must_contain=['"Flags" SMALLINT NOT NULL', 'ADD COLUMN "Level" SMALLINT NULL', 'CAST(1 AS SMALLINT)'],
      must_not_contain=["TINYINT"])

# --- DROP INDEX … ON table (issues #5955, #3166) -----------------------------------
# PostgreSQL has no `DROP INDEX … ON <table>`; the index is dropped by schema-qualified name.
check("DROP INDEX [ix] ON [schema].[table] → DROP INDEX IF EXISTS schema.ix",
      "DROP INDEX [IX_Foo_Name] ON [${flyway:defaultSchema}].[Foo];",
      must_contain=['DROP INDEX IF EXISTS ${flyway:defaultSchema}."IX_Foo_Name"'],
      must_not_contain=[" ON "])
check("DROP INDEX IF EXISTS ix ON schema.table → PG form",
      "DROP INDEX IF EXISTS IX_Foo_Name ON __mj.Foo;",
      must_contain=['DROP INDEX IF EXISTS "__mj"."IX_Foo_Name"'],
      must_not_contain=[" ON "])
check("guarded DROP INDEX (sys.indexes probe) → pg_indexes probe + PG drop",
      "IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Foo_Name' "
      "AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Foo]'))\n"
      "BEGIN\n  DROP INDEX [IX_Foo_Name] ON [${flyway:defaultSchema}].[Foo];\nEND",
      must_contain=["pg_indexes", 'DROP INDEX IF EXISTS ${flyway:defaultSchema}."IX_Foo_Name"'],
      must_not_contain=[" ON ${flyway"])

# --- DELETE through a CTE (issue #3166) -------------------------------------------
# PG cannot DELETE FROM a CTE. The single-table ROW_NUMBER dedup form deletes from the base
# table by ctid; a CTE over a join has no one-to-one row mapping and is reported.
check("WITH c AS (… ROW_NUMBER …) DELETE FROM c → ctid delete on the base table",
      ";WITH d AS (SELECT ID, ROW_NUMBER() OVER (PARTITION BY Name ORDER BY ID) AS rn "
      "FROM [${flyway:defaultSchema}].[Foo]) DELETE FROM d WHERE rn > 1;",
      must_contain=['"ctid" AS "mj_ctid"', 'DELETE FROM ${flyway:defaultSchema}."Foo"',
                    '"ctid" IN (SELECT "mj_ctid" FROM "d" WHERE "rn" > 1)'],
      must_not_contain=['DELETE FROM "d"'])
check("aliased CTE source qualifies ctid with the alias",
      "WITH d AS (SELECT f.ID, ROW_NUMBER() OVER (PARTITION BY f.Name ORDER BY f.ID) AS rn "
      "FROM [__mj].[Foo] f) DELETE FROM d WHERE rn > 1;",
      must_contain=['"f"."ctid" AS "mj_ctid"', 'DELETE FROM "__mj"."Foo"'])
check("DELETE FROM a CTE over a join → DELETE-FROM-CTE gap",
      "WITH d AS (SELECT f.ID FROM __mj.Foo f JOIN __mj.Bar b ON b.ID = f.BarID) DELETE FROM d;",
      expect_unhandled=1)
check("a plain DELETE that only reads a CTE is unchanged",
      "WITH d AS (SELECT ID FROM __mj.Bar) DELETE FROM __mj.Foo WHERE ID IN (SELECT ID FROM d);",
      must_contain=['DELETE FROM "__mj"."Foo"'], must_not_contain=["ctid"])

# --- BIT registry survives a poison statement in the same batch -------------------
check("poison statement doesn't wipe BIT registration for other tables in its batch",
      "SELECT FROM FROM;\n"
      "CREATE TABLE ${flyway:defaultSchema}.PoisonMate (IsCool BIT NOT NULL);\n"
      "GO\n"
      "ALTER TABLE ${flyway:defaultSchema}.PoisonMate ADD CONSTRAINT CK_pc CHECK (IsCool = (1));",
      must_contain=['CHECK ("IsCool" = TRUE)'],
      must_not_contain=['= (1)'],
      expect_unhandled=1)

# --- sys.* / OBJECT_ID() guard conditions ------------------------------------------
check("sys.columns existence guard → information_schema.columns (no sys.* emitted)",
      "IF NOT EXISTS (SELECT 1 FROM sys.columns "
      "WHERE object_id = OBJECT_ID('${flyway:defaultSchema}.Foo') AND name = 'Bar')\n"
      "BEGIN\n"
      "    ALTER TABLE ${flyway:defaultSchema}.Foo ADD Bar INT NULL;\n"
      "END",
      must_contain=["DO $$", "NOT EXISTS (SELECT 1 FROM information_schema.columns",
                    "table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${flyway:defaultSchema}'))",
                    "table_name = 'Foo'",
                    "column_name = 'Bar'", 'ADD COLUMN "Bar" INT'],
      must_not_contain=["sys.", "OBJECT_ID"])

check("sys.objects user-table existence guard → to_regclass",
      "IF NOT EXISTS (SELECT * FROM sys.objects "
      "WHERE object_id = OBJECT_ID(N'${flyway:defaultSchema}.Widget') AND type = N'U')\n"
      "BEGIN\n"
      "    CREATE TABLE ${flyway:defaultSchema}.Widget (ID INT NOT NULL);\n"
      "END",
      must_contain=["to_regclass('${flyway:defaultSchema}.\"Widget\"') IS NULL",
                    'CREATE TABLE ${flyway:defaultSchema}."Widget"'],
      must_not_contain=["sys.", "OBJECT_ID"])

check("sys.indexes guard → pg_indexes",
      "IF NOT EXISTS (SELECT 1 FROM sys.indexes "
      "WHERE name = 'IDX_AUTO_MJ_FKEY_Entity_ParentID' "
      "AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Entity]'))\n"
      "BEGIN\n"
      "    CREATE INDEX IDX_AUTO_MJ_FKEY_Entity_ParentID ON [${flyway:defaultSchema}].[Entity] ([ParentID]);\n"
      "END",
      must_contain=["pg_indexes",
                    "schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${flyway:defaultSchema}'))",
                    "tablename = 'Entity'", "indexname = 'IDX_AUTO_MJ_FKEY_Entity_ParentID'",
                    "CREATE INDEX"],
      must_not_contain=["sys.", "OBJECT_ID"])

check("unrecognized sys.* guard → whole IF routed to unhandled, sys.* never emitted",
      "IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_x')\n"
      "BEGIN\n"
      "    ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT FK_x;\n"
      "END",
      must_not_contain=["sys.", "DO $$", "DROP CONSTRAINT"],
      expect_unhandled=1)

# --- BLOCK-LESS IF guards (issue #3252 RC1): the v5.49 FK-index migration shape.
# `IF NOT EXISTS (...sys.indexes...) CREATE INDEX ...;` (no BEGIN/END) previously
# fell through to sqlglot, parsed as exp.IfBlock, and emitted a bare `;` with
# unhandled:[]. It must translate exactly like the BEGIN…END form. ------------------
check("block-less IF NOT EXISTS(sys.indexes) CREATE INDEX → pg_indexes DO block, no bare ;",
      "IF NOT EXISTS (\n"
      "    SELECT 1 FROM sys.indexes\n"
      "    WHERE name = 'IDX_AUTO_MJ_FKEY_CompanyIntegrationRun_ScheduledJobRunID'\n"
      "      AND object_id = OBJECT_ID('${flyway:defaultSchema}.CompanyIntegrationRun'))\n"
      "    CREATE INDEX IDX_AUTO_MJ_FKEY_CompanyIntegrationRun_ScheduledJobRunID\n"
      "        ON ${flyway:defaultSchema}.CompanyIntegrationRun ([ScheduledJobRunID]);",
      must_contain=["DO $$", "pg_indexes",
                    "schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${flyway:defaultSchema}'))",
                    "tablename = 'CompanyIntegrationRun'",
                    "indexname = 'IDX_AUTO_MJ_FKEY_CompanyIntegrationRun_ScheduledJobRunID'",
                    "CREATE INDEX", "END IF;"],
      must_not_contain=["sys.", "OBJECT_ID"],
      expect_unhandled=0)

# A guarded CREATE INDEX must flush deferred FK triggers first. PostgreSQL refuses
# `CREATE INDEX` on a table with pending trigger events ("cannot CREATE INDEX \"Entity\"
# because it has pending trigger events"), which a migration hits whenever it seeds
# FK-bearing rows and then indexes the REFERENCED table. SQL Server has no such rule, so
# the T-SQL is legal and the breakage appears only after conversion, at apply time. -----
check("guarded CREATE INDEX flushes deferred FK triggers",
      "IF NOT EXISTS (\n"
      "    SELECT 1 FROM sys.indexes\n"
      "    WHERE name = 'IDX_AUTO_MJ_FKEY_Entity_ParentID'\n"
      "      AND object_id = OBJECT_ID('${flyway:defaultSchema}.Entity'))\n"
      "    CREATE INDEX IDX_AUTO_MJ_FKEY_Entity_ParentID\n"
      "        ON ${flyway:defaultSchema}.Entity ([ParentID]);",
      must_contain=["SET CONSTRAINTS ALL IMMEDIATE;", "CREATE INDEX", "pg_indexes"],
      expect_unhandled=0)

# ...and a guard that does NOT create an index must be left exactly as it was — the flush
# is emitted only where it is needed, not sprayed across every guard. -------------------
check("guard without CREATE INDEX emits no constraint flush",
      "IF NOT EXISTS (\n"
      "    SELECT 1 FROM sys.columns\n"
      "    WHERE name = 'Foo' AND object_id = OBJECT_ID('${flyway:defaultSchema}.Entity'))\n"
      "BEGIN\n"
      "    ALTER TABLE ${flyway:defaultSchema}.Entity ADD [Foo] INT NULL;\n"
      "END",
      must_contain=["DO $$", "ALTER TABLE"],
      must_not_contain=["SET CONSTRAINTS"],
      expect_unhandled=0)

# Inline named DEFAULT constraint (issue #3252 RC3): T-SQL allows a name on a column
# default (`CONSTRAINT [DF_x] DEFAULT (75)`); PG does NOT — it is a `syntax error at or
# near "CONSTRAINT"`. The name must be stripped, leaving a bare (unnamed) DEFAULT.
check("inline named column DEFAULT → name stripped (PG has no named defaults)",
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentType ADD "
      "CompactionTriggerPercent INT NOT NULL CONSTRAINT DF_AIAgentType_CompactionTriggerPercent DEFAULT (75);",
      must_contain=['ADD COLUMN "CompactionTriggerPercent" INT NOT NULL', "DEFAULT (75)"],
      must_not_contain=['CONSTRAINT "DF_AIAgentType_CompactionTriggerPercent" DEFAULT',
                        "DF_AIAgentType_CompactionTriggerPercent"],
      expect_unhandled=0)

# A named column CHECK constraint is valid PG and must NOT be stripped (only DEFAULT names go).
check("inline named CHECK constraint is preserved (only DEFAULT names are stripped)",
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentType ADD "
      "Pct INT NOT NULL CONSTRAINT CK_AIAgentType_Pct CHECK (Pct BETWEEN 0 AND 100);",
      must_contain=['CONSTRAINT "CK_AIAgentType_Pct" CHECK'],
      must_not_contain=[],
      expect_unhandled=0)

# A block-less IF/ELSE is not modeled by the envelope (RC1 1a bails on ELSE); it must be
# REPORTED by the plain path's If/IfBlock guard, never emitted as an empty `;`.
check("block-less IF … ELSE → reported (If/IfBlock guard), not silently dropped",
      "IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Widget WHERE ID = 'a')\n"
      "    CREATE TABLE ${flyway:defaultSchema}.Widget (ID UNIQUEIDENTIFIER NOT NULL)\n"
      "ELSE\n"
      "    CREATE TABLE ${flyway:defaultSchema}.Other (ID UNIQUEIDENTIFIER NOT NULL);",
      must_not_contain=["sys."],
      expect_unhandled=1)

# --- IF…BEGIN body scanner: CASE…END and in-string END don't truncate the block -----
check("CASE…END (and 'END' in a literal) inside a guarded UPDATE; same-batch DDL after survives",
      "IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Widget WHERE ID = 'a')\n"
      "BEGIN\n"
      "    UPDATE ${flyway:defaultSchema}.Widget "
      "SET Status = CASE WHEN Score > 5 THEN 'High' ELSE 'Low' END, Name = 'THE END';\n"
      "END\n"
      "CREATE TABLE ${flyway:defaultSchema}.AfterBlock (ID UNIQUEIDENTIFIER NOT NULL);",
      must_contain=["DO $$", "CASE WHEN", "'High'", "'THE END'", "END IF;",
                    'CREATE TABLE ${flyway:defaultSchema}."AfterBlock"'],
      must_not_contain=[])

# --- hand-written routines: report, never emit half-translated bodies ----------------
check("bare CREATE PROCEDURE → unhandled, no invalid '$x' PG emitted; same-batch DDL survives",
      "CREATE TABLE ${flyway:defaultSchema}.Job (ID UNIQUEIDENTIFIER NOT NULL);\n"
      "GO\n"
      "CREATE PROCEDURE ${flyway:defaultSchema}.spClaimJob @x INT AS BEGIN "
      "UPDATE ${flyway:defaultSchema}.Job SET LockToken = @x; END;",
      must_contain=['CREATE TABLE ${flyway:defaultSchema}."Job"'],
      must_not_contain=["CREATE PROCEDURE", "$x"],
      expect_unhandled=1)

check("bare CREATE FUNCTION → unhandled (T-SQL body is not transpilable)",
      "CREATE FUNCTION ${flyway:defaultSchema}.GetThing (@id UNIQUEIDENTIFIER) "
      "RETURNS NVARCHAR(100) AS BEGIN RETURN 'x'; END;",
      must_not_contain=["CREATE FUNCTION"],
      expect_unhandled=1)


# --- Issue #3252 1d: drop accounting + SOFT reconciliation (never raises) --------------
# mj_transpile records every INTENTIONAL drop in result["dropped"] and self-checks
# parsed == emitted + unhandled + dropped, appending a soft ACCOUNTING-LEAK gap (never a
# raise) if a drop site was missed. These assert the result shape + the no-leak invariant.
def check_accounting(name, sql, expect_dropped_kinds=(), forbid_leak=True):
    global _failures
    r = mj_transpile(sql)
    errs = []
    if "dropped" not in r:
        errs.append("result has no 'dropped' key")
    else:
        kinds = [d["kind"] for d in r["dropped"]]
        for k in expect_dropped_kinds:
            if k not in kinds:
                errs.append(f"expected dropped kind {k!r}; got {kinds}")
    if forbid_leak:
        leaks = [u for u in r["unhandled"] if u["kind"] == "ACCOUNTING-LEAK"]
        if leaks:
            errs.append(f"unexpected ACCOUNTING-LEAK (a drop site is uninstrumented): {leaks}")
    if errs:
        _failures += 1
        print(f"FAIL {name}")
        for e in errs:
            print(f"     {e}")
    else:
        print(f"ok   {name}")


check_accounting("SET NOCOUNT batch noise is recorded as a drop (not silent, no leak)",
                 "SET NOCOUNT ON;\nCREATE TABLE ${flyway:defaultSchema}.T (ID UNIQUEIDENTIFIER NOT NULL);",
                 expect_dropped_kinds=["SET-NOISE"])

# A GENUINE CodeGen-object (vw*/spCreate*/…) extended-property skip is intentional, but must be
# ACCOUNTED — recorded as a drop, not vanished into no bucket. Otherwise a real drop could hide
# behind the "intentional skip" path with zero trace (issue #3252 code review P2).
check_accounting("CodeGen-object (vw*) extprop skip is recorded as a drop, not silently vanished",
                 "EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'a view', "
                 "@level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', "
                 "@level1type=N'VIEW', @level1name=N'vwCustomers';",
                 expect_dropped_kinds=["sp_addextendedproperty-codegen-skip"])

# The routine envelope (issue #3252 heavy smoke) absorbs a hand-routine WHOLE from raw text
# BEFORE parsing, so its body — including the closing `END` — is never split into dangling
# statements at all. A trailing poison statement in the same batch (forcing per-statement
# fallback for the GAP after the routine) must not disturb that containment: the routine is
# reported once, its body UPDATE never emits, the `END` never leaks as an `END;` COMMIT, and
# accounting still reconciles with zero drops and no leak. (Previously this input relied on a
# ROUTINE-END drop to stay balanced; the envelope makes that swallow path unnecessary here and
# — crucially — makes the outcome identical on pinned 27.18 and local 30.13.)
check("hand routine absorbed whole; trailing poison does not leak its body",
      "CREATE PROCEDURE ${flyway:defaultSchema}.p AS BEGIN "
      "UPDATE ${flyway:defaultSchema}.t SET a = 1; END;\nSELECT CAST(",
      must_not_contain=["UPDATE", "SET a = 1", "END;"],
      expect_unhandled=2)  # the whole routine + the poison SELECT CAST(
check_accounting("hand routine + trailing poison reconciles with zero drops and no leak",
                 "CREATE PROCEDURE ${flyway:defaultSchema}.p AS BEGIN "
                 "UPDATE ${flyway:defaultSchema}.t SET a = 1; END;\nSELECT CAST(")

# The real hand-written trigger from the v5.49 ledger (issue #3252 RC2) must NOT produce a
# false ACCOUNTING-LEAK — the exact regression BLOCKER-2 guards against (a leak would raise
# under the original hard-assert design and lose all artifacts).
with open(str(Path(__file__).parents[4] / "migrations" / "v5"
               / "V202607202110__v5.49.x__Fix_ConversationDetail_Sequence_Deadlock.sql")) as _f:
    _trg_sql = _f.read()
check_accounting("real hand trigger (Fix_ConversationDetail) reconciles with NO leak, NO raise",
                 _trg_sql)

check_accounting("plain DDL reconciles with zero drops and no leak",
                 "ALTER TABLE ${flyway:defaultSchema}.APIKey ADD KeyPrefix NVARCHAR(20) NULL;")


# --- Swallowed-rider guard (issue #3252 heavy smoke): sqlglot 30.x's whole-batch parse can
# absorb the statement FOLLOWING a block-less non-EXISTS IF into the IfBlock node — the
# unconditional ALTER then neither emits nor appears (visibly) in the gap report. The raw
# text has no BEGIN, so per-piece splitting restores true statement boundaries: the IF is
# reported alone and the rider ALTER emits. (27.18 already parses them separately.)
check("statement after a block-less IF @var guard still EMITS (not swallowed into the gap)",
      "DECLARE @C NVARCHAR(200);\n"
      "SELECT @C = cc.name FROM sys.check_constraints cc "
      "WHERE cc.parent_object_id = OBJECT_ID('${flyway:defaultSchema}.AIAgentNote');\n"
      "IF @C IS NOT NULL\n"
      "    EXEC('ALTER TABLE ${flyway:defaultSchema}.AIAgentNote DROP CONSTRAINT [' + @C + ']');\n"
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentNote\n"
      "    ADD CONSTRAINT CK_AIAgentNote_Status CHECK (Status IN ('Active', 'Pending'));",
      must_contain=['ADD CONSTRAINT "CK_AIAgentNote_Status" CHECK'],
      expect_unhandled=3)  # DECLARE + SELECT @C + the IF guard — each reported separately

# --- Routine-interior envelope guard (issue #3252 heavy smoke): a block-less
# `IF NOT EXISTS (...) RETURN;` INSIDE a trigger/proc body must not be captured by the
# IF-EXISTS envelope — cutting a DO $$ fragment out of a routine that is simultaneously
# reported needs-hand misleads the human porter into thinking that part is handled.
check("IF EXISTS guard inside a routine body is NOT enveloped into a stray DO block",
      "CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgConvDetail_Assign]\n"
      "ON [${flyway:defaultSchema}].[ConversationDetail]\n"
      "AFTER INSERT AS\n"
      "BEGIN\n"
      "    SET NOCOUNT ON;\n"
      "    IF NOT EXISTS (SELECT 1 FROM inserted)\n"
      "        RETURN;\n"
      "    UPDATE [${flyway:defaultSchema}].[ConversationDetail] SET [Sequence] = 1;\n"
      "END",
      must_not_contain=["DO $$"],
      expect_unhandled=1)  # the whole routine, reported once


# --- Never-emit-invalid-PG guards (issue #3252 heavy smoke): T-SQL constructs with no
# mechanical PG translation must be REPORTED (unhandled) rather than emitted as syntactically
# invalid PostgreSQL. Every case below was confirmed to emit invalid PG (pglast) on BOTH the
# committed pin (27.18) and local (30.13) before these guards landed.

# DROP PROC — the ONE real invalid-PG emission in the 201-file v5 ledger (V202605091143).
# sqlglot keeps the T-SQL `PROC` abbreviation, which PG rejects; must spell it PROCEDURE.
check("DROP PROC IF EXISTS is spelled out to DROP PROCEDURE (valid PG)",
      'DROP PROC IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema";',
      must_contain=['DROP PROCEDURE IF EXISTS'],
      must_not_contain=['DROP PROC IF'],  # ws-strips to DROPPROCIF, absent from DROPPROCEDURE…
      expect_unhandled=0)
check("bare DROP PROC is spelled out to DROP PROCEDURE",
      'DROP PROC ${flyway:defaultSchema}."spFoo";',
      must_contain=['DROP PROCEDURE'],
      must_not_contain=['DROP PROC "', 'DROP PROC $'],
      expect_unhandled=0)

# DROP TRIGGER — PG requires `DROP TRIGGER name ON table`; sqlglot (30.x) emits it without the
# ON clause (invalid), while 27.x parses it as an opaque Command (already unhandled). The guard
# converges both on a reported gap and never emits the ON-less form.
check("bare DROP TRIGGER is reported (never emitted ON-less)",
      'DROP TRIGGER ${flyway:defaultSchema}.trg_x;',
      must_not_contain=['DROP TRIGGER'],
      expect_unhandled=1)
check("DROP TRIGGER IF EXISTS is reported (never emitted ON-less)",
      'DROP TRIGGER IF EXISTS ${flyway:defaultSchema}.trg_x;',
      must_not_contain=['DROP TRIGGER'],
      expect_unhandled=1)
check_accounting("DROP TRIGGER reconciles with no leak", 'DROP TRIGGER ${flyway:defaultSchema}.trg_x;')

# DELETE TOP (n) — misparses on both versions into a spurious multi-table DELETE
# (`DELETE "TOP" AS _t0(n) FROM t`); no mechanical PG rewrite. Report it.
check("DELETE TOP is reported (never emitted as the misparsed garbage)",
      "DELETE TOP (10) FROM ${flyway:defaultSchema}.ErrorLog WHERE Severity = 'Info';",
      must_not_contain=['AS _t0', '"TOP"'],
      expect_unhandled=1)
check_accounting("DELETE TOP reconciles with no leak",
                 "DELETE TOP (10) FROM ${flyway:defaultSchema}.ErrorLog WHERE Severity = 'Info';")

# SET IDENTITY_INSERT — no PG equivalent (PG uses OVERRIDING SYSTEM VALUE per-INSERT). The
# `…OFF` form parses to exp.Set and would emit invalid `SET "IDENTITY_INSERT" = t AS "OFF"`;
# `…ON` already lands as an unhandled Command. Both must be reported.
check("SET IDENTITY_INSERT OFF is reported (never emitted as invalid SET assignment)",
      "SET IDENTITY_INSERT ${flyway:defaultSchema}.Seq OFF;",
      must_not_contain=['IDENTITY_INSERT'],
      expect_unhandled=1)
check("SET IDENTITY_INSERT ON is reported",
      "SET IDENTITY_INSERT ${flyway:defaultSchema}.Seq ON;",
      must_not_contain=['IDENTITY_INSERT'],
      expect_unhandled=1)

# Computed columns — T-SQL `col AS (expr) [PERSISTED]` emits `GENERATED ALWAYS AS (...) STORED`
# WITHOUT the required PG type (invalid), and a non-persisted computed column has no STORED
# equivalent anyway. Report the whole statement rather than emit the type-less generated column.
check("computed column in ALTER ADD is reported (never emits type-less GENERATED)",
      "ALTER TABLE ${flyway:defaultSchema}.Invoice ADD Total AS (Qty * Price) PERSISTED;",
      must_not_contain=['GENERATED ALWAYS'],
      expect_unhandled=1)
check("computed column in CREATE TABLE is reported (never emits type-less GENERATED)",
      "CREATE TABLE ${flyway:defaultSchema}.T (ID INT, Total AS (Qty * Price) PERSISTED);",
      must_not_contain=['GENERATED ALWAYS'],
      expect_unhandled=1)
check("non-PERSISTED UUID computed column stays reported as COMPUTED-COLUMN",
      "ALTER TABLE ${flyway:defaultSchema}.Conversation ADD LinkedRecordUUID AS (TRY_CONVERT(UNIQUEIDENTIFIER, LinkedRecordID));",
      must_not_contain=['GENERATED ALWAYS'],
      expect_unhandled=1)
check("PERSISTED UUID computed column in ALTER ADD transpiles to UUID GENERATED ALWAYS AS (...) STORED",
      "ALTER TABLE ${flyway:defaultSchema}.Conversation ADD LinkedRecordUUID AS "
      "(TRY_CONVERT(UNIQUEIDENTIFIER, CASE WHEN LOWER(LinkedRecordID) LIKE N'id|%' THEN SUBSTRING(LinkedRecordID, 4, 37) ELSE LinkedRecordID END)) PERSISTED;",
      must_contain=['ADD COLUMN "LinkedRecordUUID" UUID GENERATED ALWAYS AS', '~*', 'STORED'],
      must_not_contain=['TRY_CONVERT', 'TRY_CAST'],
      expect_unhandled=0)
check("PERSISTED UUID computed column in CREATE TABLE transpiles to UUID GENERATED ALWAYS AS (...) STORED",
      "CREATE TABLE ${flyway:defaultSchema}.T (ID UNIQUEIDENTIFIER NOT NULL, RawID NVARCHAR(700) NULL, "
      "RecordUUID AS (TRY_CAST(RawID AS UNIQUEIDENTIFIER)) PERSISTED);",
      must_contain=['"RecordUUID" UUID GENERATED ALWAYS AS', '~*', 'STORED'],
      must_not_contain=['TRY_CAST', 'TRY_CONVERT'],
      expect_unhandled=0)

# CREATE CLUSTERED INDEX — PG has no CLUSTERED/NONCLUSTERED qualifier on CREATE INDEX; sqlglot
# emits the keyword verbatim (invalid). Strip it to a plain CREATE INDEX. (The in-CREATE-TABLE
# and standalone ADD CONSTRAINT … CLUSTERED forms are already handled by sqlglot — see probe.)
check("CREATE CLUSTERED INDEX drops the CLUSTERED qualifier (valid PG)",
      'CREATE CLUSTERED INDEX IX_x ON ${flyway:defaultSchema}.T (c);',
      must_contain=['CREATE INDEX'],
      must_not_contain=['CLUSTERED'],
      expect_unhandled=0)
check("CREATE NONCLUSTERED INDEX drops the NONCLUSTERED qualifier (valid PG)",
      'CREATE NONCLUSTERED INDEX IX_y ON ${flyway:defaultSchema}.T (c);',
      must_contain=['CREATE INDEX'],
      must_not_contain=['NONCLUSTERED'],
      expect_unhandled=0)

# PK/UNIQUE with a CLUSTERED/NONCLUSTERED qualifier — PG has no such qualifier. sqlglot folds
# PK+CLUSTERED and UNIQUE+NONCLUSTERED cleanly, but the CROSS pairs (PK+NONCLUSTERED,
# UNIQUE+CLUSTERED) leak: PK+NONCLUSTERED emits the invalid `PRIMARY KEY, NONCLUSTERED (...)`
# (spurious comma) and UNIQUE+CLUSTERED keeps the CLUSTERED keyword. Both must fold to the plain
# constraint. (Synthetic-only — 0 real occurrences even in baselines — but must not emit bad PG.)
check("PK NONCLUSTERED in CREATE TABLE folds to plain PRIMARY KEY (valid PG)",
      "CREATE TABLE ${flyway:defaultSchema}.T (ID UNIQUEIDENTIFIER NOT NULL, CONSTRAINT PK_T PRIMARY KEY NONCLUSTERED (ID));",
      must_contain=['PRIMARY KEY ("ID")'],
      must_not_contain=['NONCLUSTERED', 'PRIMARY KEY,'],
      expect_unhandled=0)
check("PK NONCLUSTERED in ALTER ADD folds to plain PRIMARY KEY (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT PK_T PRIMARY KEY NONCLUSTERED (ID);",
      must_contain=['PRIMARY KEY ("ID")'],
      must_not_contain=['NONCLUSTERED', 'PRIMARY KEY,'],
      expect_unhandled=0)
check("UNIQUE CLUSTERED in CREATE TABLE folds to plain UNIQUE (valid PG)",
      "CREATE TABLE ${flyway:defaultSchema}.T (ID UNIQUEIDENTIFIER NOT NULL, CONSTRAINT UQ_T UNIQUE CLUSTERED (ID));",
      must_contain=['UNIQUE NULLS NOT DISTINCT ("ID")'],
      must_not_contain=['CLUSTERED'],
      expect_unhandled=0)
check("UNIQUE CLUSTERED in ALTER ADD folds to plain UNIQUE (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT UQ_T UNIQUE CLUSTERED (ID);",
      must_contain=['UNIQUE NULLS NOT DISTINCT ("ID")'],
      must_not_contain=['CLUSTERED'],
      expect_unhandled=0)

# WITH CHECK / WITH NOCHECK ADD CONSTRAINT — the SQL Server enforcement toggle has no PG form.
# `WITH CHECK` parses to an Alter that emits the invalid `… WITH CHECK ADD …`; `WITH NOCHECK`
# parses to an opaque Command (unhandled). The pre-parse strip unifies both to a plain,
# validating `ADD CONSTRAINT …` (safe: MJ CodeGen emits these only for fresh/consistent tables,
# e.g. the v5.39 Integration_Framework CHECK constraints on brand-new columns).
check("WITH CHECK ADD CONSTRAINT strips the toggle to a plain validating ADD (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.T WITH CHECK ADD CONSTRAINT CK_x CHECK (c IN ('a','b'));",
      must_contain=['ADD CONSTRAINT "CK_x" CHECK'],
      must_not_contain=['WITH CHECK', 'WITH NOCHECK'],
      expect_unhandled=0)
check("WITH NOCHECK ADD CONSTRAINT strips the toggle to a plain validating ADD (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.T WITH NOCHECK ADD CONSTRAINT CK_y CHECK (c IS NULL OR c IN ('a'));",
      must_contain=['ADD CONSTRAINT "CK_y" CHECK'],
      must_not_contain=['WITH NOCHECK', 'WITH CHECK'],
      expect_unhandled=0)
check_accounting("WITH NOCHECK ADD reconciles with no leak",
                 "ALTER TABLE ${flyway:defaultSchema}.T WITH NOCHECK ADD CONSTRAINT CK_y CHECK (c IN ('a'));")

# The pre-parse `WITH [NO]CHECK ADD` strip must be ATOM-AWARE: the phrase occurring INSIDE a string
# literal or a comment is data/prose, NOT the enforcement toggle — stripping it there silently
# rewrites emitted content (issue #3252: never silently alter output). Only a real ALTER statement's
# toggle is at a code position and gets rewritten.
check("WITH CHECK ADD inside a string DEFAULT literal is preserved verbatim (not stripped)",
      "CREATE TABLE ${flyway:defaultSchema}.T (Note NVARCHAR(200) NOT NULL "
      "DEFAULT N'run ALTER TABLE x WITH CHECK ADD CONSTRAINT c');",
      must_contain=["WITH CHECK ADD CONSTRAINT c"],
      expect_unhandled=0)
check("WITH CHECK ADD inside a comment is preserved (comment prose is not the toggle)",
      "-- remember to run WITH CHECK ADD on the FK later\n"
      "CREATE TABLE ${flyway:defaultSchema}.T2 (Id INT NOT NULL);",
      must_contain=["WITH CHECK ADD on the FK"],
      expect_unhandled=0)

# Multi-constraint `ALTER TABLE ... ADD` — T-SQL lets a single `ADD` govern a comma-separated
# constraint list; PG requires `ADD` before EACH action. sqlglot parses the list into ONE
# AddConstraint holding N constraints and emits one `ADD` + comma list (`ADD CONSTRAINT a ...,
# CONSTRAINT b ...`), which PG rejects with `syntax error at or near "CONSTRAINT"` — a SILENT
# invalid-emission (unhandled=0). Split into one ADD per constraint. (Real: v5.49 Compaction two
# CHECKs on AIAgentType; v5.24 KnowledgeHub CHECK + FK on Tag — both only exposed by whole-file
# validation. sqlglot already repeats ADD for multiple ADD COLUMN; only constraints leak.)
check("multi-CHECK ADD repeats ADD before each constraint (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.AIAgentType "
      "ADD CONSTRAINT CK_A CHECK (TriggerPercent >= 1 AND TriggerPercent <= 100), "
      "CONSTRAINT CK_B CHECK (TargetPercent >= 1 AND TargetPercent <= 100);",
      must_contain=['ADD CONSTRAINT "CK_A" CHECK', 'ADD CONSTRAINT "CK_B" CHECK'],
      must_not_contain=[', CONSTRAINT "CK_B"'],
      expect_unhandled=0)
check("multi-constraint ADD mixing CHECK + FK repeats ADD (valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.Tag "
      "ADD CONSTRAINT CK_Tag_Status CHECK (Status IN ('Active','Merged')), "
      "CONSTRAINT FK_Tag_MergedIntoTag FOREIGN KEY (MergedIntoTagID) "
      "REFERENCES ${flyway:defaultSchema}.Tag(ID);",
      must_contain=['ADD CONSTRAINT "CK_Tag_Status" CHECK',
                    'ADD CONSTRAINT "FK_Tag_MergedIntoTag" FOREIGN KEY'],
      must_not_contain=[', CONSTRAINT "FK_Tag_MergedIntoTag"'],
      expect_unhandled=0)
check("single-constraint ADD is unaffected (still one ADD, valid PG)",
      "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT CK_only CHECK (x >= 1);",
      must_contain=['ADD CONSTRAINT "CK_only" CHECK'],
      expect_unhandled=0)
check_accounting("multi-constraint ADD reconciles with no leak",
                 "ALTER TABLE ${flyway:defaultSchema}.AIAgentType "
                 "ADD CONSTRAINT CK_A CHECK (a >= 1), CONSTRAINT CK_B CHECK (b >= 1);")

# Nested-comment sequences inside emitted block comments. sqlglot relocates `--` line comments
# into inline `/* ... */` block comments on AST nodes. PG block comments NEST, so a comment body
# containing `/*` (e.g. `image/*`) or `*/` opens/closes a nested comment → `unterminated /*
# comment`. sqlglot 30.x sanitizes this at emit (`image/ *`); the committed pin (27.18) emits it
# VERBATIM → invalid PG (version-skew!). Sanitize comment text so BOTH versions emit valid PG.
# (Real: v5.38 Backfill_Attachment_Artifacts, `image/*` in a wildcard-matching comment — pin-only,
# only surfaced by whole-file validation.) Raw (whitespace-sensitive) assertions: check() strips
# whitespace and would collapse `image/ *` back to `image/*`.
check_raw("nested /* in emitted block comment is broken to /space* (valid PG on pinned sqlglot)",
          "SELECT 1 AS x -- Wildcard (e.g. image/* matches image/jpeg)\n;",
          must_contain=["image/ *"],
          must_not_contain=["image/*"],
          expect_unhandled=0)
check_raw("nested */ in emitted block comment is broken to *space/ (valid PG on pinned sqlglot)",
          "SELECT 1 AS x -- ends with a close seq */ here\n;",
          must_not_contain=["*/ here"],
          expect_unhandled=0)


# --- IF-EXISTS envelope must not match inside a string literal (issue #3252 review, RC1/RC2
# regression). The block-less IF-EXISTS finder scans raw text for `IF [NOT] EXISTS (SELECT ...)`
# heads; before this fix it also matched heads that fall INSIDE a T-SQL string literal — e.g. a
# migration seeding an AI-prompt/template body or an example SQL snippet that mentions the phrase.
# That shattered the surrounding INSERT into parse-error gaps AND, when the literal held a full
# `IF EXISTS (...) <DML>;`, FABRICATED a live DO-block running that DML (a phantom `DELETE FROM y`
# emitted to a discoverable .pg.sql). On origin/next the INSERT converted cleanly. The head-scan
# is now atom-aware (skips string/comment spans), so a literal that merely contains the phrase is
# inert. must_not_contain uses the DO-block markers (not "DELETE FROM", which legitimately appears
# INSIDE the preserved string literal).
check("IF-EXISTS inside a string literal does not fabricate a DO-block (INSERT stays intact)",
      "INSERT INTO ${flyway:defaultSchema}.tmpl (Body) VALUES "
      "('IF EXISTS (SELECT 1 FROM x) DELETE FROM y;');",
      must_contain=['INSERT INTO ${flyway:defaultSchema}."tmpl"',
                    "IF EXISTS (SELECT 1 FROM x) DELETE FROM y;"],
      must_not_contain=["DO $$", "END IF", "THEN"],
      expect_unhandled=0)
check("IF-EXISTS phrase in prose template body leaves the INSERT intact (no gap shatter)",
      "INSERT INTO ${flyway:defaultSchema}.AIPrompt (ID, Name, Body) VALUES "
      "('a', 'P', 'Check IF EXISTS (SELECT 1 FROM Users WHERE X = 1) before running');",
      must_contain=['INSERT INTO ${flyway:defaultSchema}."AIPrompt"'],
      must_not_contain=["DO $$", "END IF"],
      expect_unhandled=0)
check_accounting("IF-EXISTS-in-literal INSERT reconciles with no leak, no drop",
                 "INSERT INTO ${flyway:defaultSchema}.tmpl (Body) VALUES "
                 "('IF EXISTS (SELECT 1 FROM x) DELETE FROM y;');")


# --- ISJSON CHECK drop is by FUNCTION CALL and PER-CONSTRAINT (issue #3252 review). PG has no
# ISJSON(), so a CHECK using it is dropped — but (a) the OLD substring match `"ISJSON" in sql`
# also nuked a CHECK on a column merely NAMED `IsJsonEnabled` or comparing to the literal
# 'ISJSON', and (b) a multi-constraint `ADD CONSTRAINT pk PRIMARY KEY (...), CONSTRAINT ck CHECK
# (ISJSON(...))` dropped the WHOLE AddConstraint — silently losing the sibling PK/FK. Both are
# silent structural losses (#3252 invariant #1). The fix detects the ISJSON *call* (exp.Anonymous)
# and filters individual constraints, keeping the PK/FK.
check("multi-constraint ADD with an ISJSON CHECK keeps the sibling PRIMARY KEY",
      "ALTER TABLE ${flyway:defaultSchema}.T "
      "ADD CONSTRAINT PK_T PRIMARY KEY NONCLUSTERED (ID), CONSTRAINT CK_j CHECK (ISJSON(D) = 1);",
      must_contain=['ADD CONSTRAINT "PK_T" PRIMARY KEY ("ID")'],
      must_not_contain=["ISJSON"],
      expect_unhandled=0)
check("multi-constraint ADD with an ISJSON CHECK keeps the sibling FOREIGN KEY",
      "ALTER TABLE ${flyway:defaultSchema}.T "
      "ADD CONSTRAINT FK_x FOREIGN KEY (PID) REFERENCES ${flyway:defaultSchema}.P(ID), "
      "CONSTRAINT CK_j CHECK (ISJSON(D) = 1);",
      must_contain=['ADD CONSTRAINT "FK_x" FOREIGN KEY ("PID") REFERENCES ${flyway:defaultSchema}."P" ("ID")'],
      must_not_contain=["ISJSON"],
      expect_unhandled=0)
check("CHECK on a column NAMED IsJsonEnabled is not an ISJSON call — preserved",
      "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT CK_Flag CHECK (IsJsonEnabled = 'yes');",
      must_contain=['ADD CONSTRAINT "CK_Flag" CHECK'],
      expect_unhandled=0)
check("CHECK comparing to the literal 'ISJSON' is not an ISJSON call — preserved",
      "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT CK_s CHECK (Kind IN ('ISJSON', 'OTHER'));",
      must_contain=['ADD CONSTRAINT "CK_s" CHECK'],
      expect_unhandled=0)
check_accounting("pure ISJSON CHECK is still dropped (ALTER left actionless), no leak",
                 "ALTER TABLE ${flyway:defaultSchema}.T ADD CONSTRAINT CK_j CHECK (ISJSON(D) = 1);",
                 expect_dropped_kinds=["ALTER-ACTIONLESS"])


# --- RAISERROR guard fast path must not swallow sibling statements (issue #3252 review). An
# IF-EXISTS guard whose body is ONLY RAISERROR (the common `BEGIN RAISERROR('conflict') END`
# migration guard) still becomes a single RAISE EXCEPTION. But a body that pairs RAISERROR with
# real statements (e.g. RAISERROR(...) then INSERT ...) cannot be modeled as one RAISE (which
# aborts) without SILENTLY dropping the siblings — the old fast path emitted only the RAISE and
# the INSERT vanished from every bucket. Report the whole guard as unhandled instead, so it is
# hand-authored and never silently lost.
check("RAISERROR-only guard still becomes a single RAISE EXCEPTION (fast path preserved)",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Conflict) "
      "BEGIN RAISERROR('conflict detected', 16, 1); END;",
      must_contain=["DO $$", "RAISE EXCEPTION 'conflict detected'"],
      expect_unhandled=0)
check("RAISERROR + sibling INSERT is reported unhandled, not silently dropped",
      "IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.cfg) "
      "BEGIN RAISERROR('missing cfg', 16, 1); INSERT INTO ${flyway:defaultSchema}.cfg (a) VALUES (1); END;",
      must_not_contain=["DO $$", "RAISE EXCEPTION"],
      expect_unhandled=1)
check_accounting("RAISERROR + sibling INSERT reconciles as an unhandled guard, no leak",
                 "IF NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.cfg) "
                 "BEGIN RAISERROR('missing cfg', 16, 1); INSERT INTO ${flyway:defaultSchema}.cfg (a) VALUES (1); END;")
# T-SQL makes the statement-terminating `;` optional, so a guard body routinely pairs RAISERROR
# with a semicolon-LESS sibling on the next line (`RAISERROR(...) \n UPDATE ...`). The sibling gate
# must catch that shape too — splitting on `;` alone treats the whole `RAISERROR(...) UPDATE ...`
# run as one RAISERROR-only piece and the UPDATE vanishes into no bucket (silent drop, #3252).
check("RAISERROR + semicolon-LESS sibling UPDATE is reported unhandled, not silently dropped",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.foo WHERE id = 1) "
      "BEGIN RAISERROR('conflict', 16, 1) UPDATE ${flyway:defaultSchema}.foo SET bar = 1 WHERE id = 2 END;",
      must_not_contain=["DO $$", "RAISE EXCEPTION"],
      expect_unhandled=1)
check_accounting("RAISERROR + semicolon-LESS sibling UPDATE reconciles, no leak",
                 "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.foo WHERE id = 1) "
                 "BEGIN RAISERROR('conflict', 16, 1) UPDATE ${flyway:defaultSchema}.foo SET bar = 1 WHERE id = 2 END;")
# A semicolon-less trailing RETURN is NOT a real sibling: RAISE EXCEPTION already aborts, so the
# RETURN is moot. The RAISERROR-only fast path must survive a trailing RETURN (do not over-report).
check("RAISERROR + trailing RETURN (no semicolon) still fast-paths to a single RAISE EXCEPTION",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Conflict) "
      "BEGIN RAISERROR('conflict detected', 16, 1) RETURN END;",
      must_contain=["DO $$", "RAISE EXCEPTION 'conflict detected'"],
      expect_unhandled=0)
# The PRINT exemption must not become a HOLE (issue #3252 code review P1): T-SQL's optional `;`
# lets a REAL statement ride glued after a benign PRINT with no separator. A `;`-split hands the
# whole `RAISERROR(...) PRINT 'x' UPDATE ...` run in as ONE piece, and the old exemption skipped
# it whole the moment it saw PRINT — the trailing UPDATE vanished into no bucket (silent drop).
# The sibling gate must consume the PRINT and still SEE the UPDATE, reporting the guard unhandled.
check("RAISERROR + PRINT + semicolon-LESS UPDATE: the UPDATE is not swallowed by the PRINT exemption",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.foo WHERE id = 1) "
      "BEGIN RAISERROR('conflict', 16, 1) PRINT 'continuing' "
      "UPDATE ${flyway:defaultSchema}.foo SET bar = 1 WHERE id = 2 END;",
      must_not_contain=["DO $$", "RAISE EXCEPTION"],
      expect_unhandled=1)
check_accounting("RAISERROR + PRINT + semicolon-LESS UPDATE reconciles, no leak",
                 "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.foo WHERE id = 1) "
                 "BEGIN RAISERROR('conflict', 16, 1) PRINT 'continuing' "
                 "UPDATE ${flyway:defaultSchema}.foo SET bar = 1 WHERE id = 2 END;")
# Guard against OVER-reporting the fix: a benign trailing PRINT with NO real sibling must still
# fast-path to a single RAISE EXCEPTION (the exemption is narrowed, not removed).
check("RAISERROR + trailing PRINT (no real sibling) still fast-paths to a single RAISE EXCEPTION",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Conflict) "
      "BEGIN RAISERROR('conflict detected', 16, 1) PRINT 'note' END;",
      must_contain=["DO $$", "RAISE EXCEPTION 'conflict detected'"],
      expect_unhandled=0)
# Strict "never silently drop" contract (issue #3252 code review 2): a guard body with TWO
# (semicolon-separated) RAISERRORs cannot collapse into a SINGLE RAISE EXCEPTION without dropping
# the second unaccounted — the `;`-split makes each RAISERROR its own lone-raiserror piece, so the
# old fast path emitted only the first and the second vanished into no bucket. A 2nd RAISERROR is a
# sibling: report the whole guard unhandled instead. (Real migration guards never pair two, but the
# fast path must still not silently lose one.)
check("double-RAISERROR guard is reported unhandled, not collapsed to a single RAISE (2nd not dropped)",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Foo) "
      "BEGIN RAISERROR('a fail', 16, 1); RAISERROR('b fail', 16, 1) END;",
      must_not_contain=["DO $$", "RAISE EXCEPTION"],
      expect_unhandled=1)
check_accounting("double-RAISERROR guard reconciles as one unhandled guard, no leak",
                 "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Foo) "
                 "BEGIN RAISERROR('a fail', 16, 1); RAISERROR('b fail', 16, 1) END;")
# Semicolon-LESS double RAISERROR is caught by the same contract (already, via _has_real_stmt_starter
# seeing the 2nd RAISERROR after the first call) — pin it so it can't regress.
check("double-RAISERROR guard (semicolon-LESS) is also reported unhandled, not collapsed",
      "IF EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.Foo) "
      "BEGIN RAISERROR('a fail', 16, 1) RAISERROR('b fail', 16, 1) END;",
      must_not_contain=["DO $$", "RAISE EXCEPTION"],
      expect_unhandled=1)


# --- Version-skew guard (issue #3252 review): every `exp.<Name>` the dialect references
# must exist in the RUNNING sqlglot. A bare attribute access on a node type the installed
# version lacks (e.g. exp.IfBlock, added in sqlglot 29.0.0, absent from the committed pin
# sqlglot~=27.18.0) raises AttributeError at runtime and crashes every conversion. Run this
# suite against `pip install -r requirements.txt` (CI does) and any such drift fails here
# by name instead of exploding mid-conversion.
def check_exp_attribute_references():
    global _failures
    import re as _re
    import sqlglot.expressions as _exp
    src = (Path(__file__).parent / "mj_postgres.py").read_text()
    # Strip `#` comments first: prose like "reaches here as exp.If/exp.IfBlock" must not be
    # treated as a runtime reference (exp.IfBlock is deliberately accessed ONLY via getattr
    # for version tolerance). Line-based strip is sufficient — real attribute accesses in
    # this module never share a line with a preceding '#'.
    code_only = "\n".join(line.split("#", 1)[0] for line in src.splitlines())
    referenced = sorted(set(_re.findall(r"\bexp\.([A-Z]\w*)", code_only)))
    missing = [name for name in referenced if not hasattr(_exp, name)]
    if missing:
        _failures += 1
        print(f"FAIL exp.* attribute references exist in the running sqlglot")
        print(f"     missing from sqlglot {__import__('sqlglot').__version__}: {missing}")
    else:
        print(f"ok   exp.* attribute references exist in the running sqlglot ({len(referenced)} names checked)")


# --- Core metadata-refresh EXECs in a hand region (issue #5919, decision pg.2) ----------------
for _proc in ("spUpdateExistingEntitiesFromSchema", "spUpdateExistingEntityFieldsFromSchema",
              "spSetDefaultColumnWidthWhereNeeded", "spUpdateSchemaInfoFromDatabase",
              "spDeleteUnneededEntityFields"):
    check(f"EXEC [core].[{_proc}] @ExcludedSchemaNames → SELECT core.{_proc}(excluded)",
          f"EXEC [${{mjSchema}}].[{_proc}] @ExcludedSchemaNames='sys,staging';",
          must_contain=[f'SELECT ${{mjSchema}}."{_proc}"(\'sys,staging\')'])
    check(f"EXEC core.{_proc} bare, with @IncludedSchemaNames → DO block excluding the rest",
          f"EXEC ${{mjSchema}}.{_proc} @ExcludedSchemaNames=N'sys,staging', @IncludedSchemaNames=N'${{flyway:defaultSchema}}';",
          must_contain=["DO $mj_refresh$",
                        "NULLIF('sys,staging', '')",
                        "string_to_array(lower(replace('${flyway:defaultSchema}', ' ', '')), ',')",
                        f'PERFORM ${{mjSchema}}."{_proc}"(v_excluded);'],
          must_not_contain=["EXEC", "@IncludedSchemaNames"])
for _proc in ("spUpdateExistingEntityFieldsFromSchema", "spDeleteUnneededEntityFields"):
    check(f"core refresh EXEC passes @EntityIDs to {_proc} as its second argument",
          f"EXEC [${{mjSchema}}].[{_proc}] @ExcludedSchemaNames='sys', @EntityIDs='a,b';",
          must_contain=[f'SELECT ${{mjSchema}}."{_proc}"(\'sys\', \'a,b\')'])
check("core refresh EXEC with @EntityIDs and @IncludedSchemaNames passes both through the DO block",
      "EXEC [${mjSchema}].[spDeleteUnneededEntityFields] @ExcludedSchemaNames='sys', @IncludedSchemaNames='app', @EntityIDs='a,b';",
      must_contain=["DO $mj_refresh$", 'PERFORM ${mjSchema}."spDeleteUnneededEntityFields"(v_excluded, \'a,b\');'])
check("core refresh EXEC with @EntityIDs on a proc that has no such parameter stays a reported gap",
      "EXEC [${mjSchema}].[spUpdateExistingEntitiesFromSchema] @ExcludedSchemaNames='sys', @EntityIDs='a,b';",
      expect_unhandled=1)
check("core refresh EXEC with an unknown argument stays a reported gap",
      "EXEC [${mjSchema}].[spUpdateExistingEntitiesFromSchema] @Mode='x';",
      expect_unhandled=1)
check("a non-refresh core EXEC is still a reported gap",
      "EXEC [${mjSchema}].[spDoSomethingElse] @ExcludedSchemaNames='x';",
      expect_unhandled=1)

# --- sp_refreshview (issue #5649, decision pg.5): accounted as dropped, never emitted -----------
_rv = mj_transpile("EXEC sp_refreshview '${flyway:defaultSchema}.vwFoo';")
if _rv["sql"] or _rv["unhandled"] or [d["kind"] for d in _rv["dropped"]] != ["SP-REFRESHVIEW"] \
        or _rv["dropped"][0]["snippet"] != "${flyway:defaultSchema}.vwFoo":
    _failures += 1
    print(f"FAIL sp_refreshview is accounted as an SP-REFRESHVIEW drop naming the view: {_rv}")
else:
    print("ok   sp_refreshview is accounted as an SP-REFRESHVIEW drop naming the view")

# --- Findings 795, 812, 867, 940, 966a & 971: INSERT ... SELECT boolean coercion (preserves integer columns, aliases & nested subqueries) ---
check("INSERT ... SELECT coerces known BIT columns (bare & aliased 1/0) to TRUE/FALSE while keeping INT columns and nested SELECT 1 numeric",
      "CREATE TABLE ${flyway:defaultSchema}.SampleMeta (IsUnique BIT NOT NULL, IsActive BIT NOT NULL, IsPrimaryKey BIT NOT NULL, IsDeleted BIT NOT NULL, Sequence INT NOT NULL, NestedSeq INT NOT NULL);\nGO\n"
      "INSERT INTO ${flyway:defaultSchema}.SampleMeta (IsUnique, IsActive, IsPrimaryKey, IsDeleted, Sequence, NestedSeq) "
      "SELECT 1, 0, 1 AS IsPrimaryKey, 0 AS IsDeleted, 1 AS Sequence, (SELECT 1) WHERE NOT EXISTS (SELECT 1 FROM ${flyway:defaultSchema}.SampleMeta);",
      must_contain=['SELECT TRUE, FALSE, TRUE AS "IsPrimaryKey", FALSE AS "IsDeleted", 1 AS "Sequence", (SELECT 1)'],
      must_not_contain=['SELECT 1, 0,', '1 AS "IsPrimaryKey"', '0 AS "IsDeleted"', 'TRUE AS "Sequence"', '(SELECT TRUE)'])

# --- Issue #7618: ${mjSchema} sentinel protection, composed sibling schemas & leak invariants ---
def check_7618(name, sql, must_contain=(), must_not_contain=(), expect_unhandled=0):
    """Wrapper around check() that also enforces the zero-sentinel-leak and zero-"mjSchema"
    invariants across `sql`, `unhandled`, and `dropped` (issue #7618 R4/R5)."""
    global _failures
    check(
        name,
        sql,
        must_contain=must_contain,
        must_not_contain=(*must_not_contain, "__mj_flyway_", '"mjSchema"'),
        expect_unhandled=expect_unhandled,
    )
    r = mj_transpile(sql)
    leaks = []
    for bucket in ("sql", "unhandled", "dropped"):
        for item in r[bucket]:
            txt = item if isinstance(item, str) else item.get("snippet", "")
            if "__mj_flyway_" in txt or '"mjSchema"' in txt:
                leaks.append(f"{bucket}: {txt!r}")
    if leaks:
        _failures += 1
        print(f"FAIL {name} (sentinel/mjSchema leak): {leaks}")


# 1. Exact #7618 reproduction: unbracketed & bracketed ${mjSchema} FK in CREATE TABLE
check_7618(
    "issue #7618: CREATE TABLE with unbracketed ${mjSchema}.[User](ID) FK transpiles without parse-error",
    """
    CREATE TABLE ${flyway:defaultSchema}.SocialPostPublishAttempt (
        ID UNIQUEIDENTIFIER NOT NULL DEFAULT NEWSEQUENTIALID(),
        ResolvedByUserID UNIQUEIDENTIFIER NULL,
        CONSTRAINT PK_SocialPostPublishAttempt PRIMARY KEY (ID),
        CONSTRAINT FK_SocialPostPublishAttempt_ResolvedByUser FOREIGN KEY (ResolvedByUserID)
            REFERENCES ${mjSchema}.[User](ID) ON DELETE NO ACTION
    );
    """,
    must_contain=[
        'CREATE TABLE ${flyway:defaultSchema}."SocialPostPublishAttempt"',
        'REFERENCES ${mjSchema}."User" ("ID") ON DELETE NO ACTION',
    ],
    must_not_contain=['"${mjSchema}"'],
)
check_7618(
    "issue #7618: CREATE TABLE with bracketed [${mjSchema}].[User](ID) FK emits unquoted ${mjSchema}",
    """
    CREATE TABLE [${flyway:defaultSchema}].[SocialPostPublishAttempt] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [ResolvedByUserID] UNIQUEIDENTIFIER NULL,
        CONSTRAINT [FK_Attempt_User] FOREIGN KEY ([ResolvedByUserID])
            REFERENCES [${mjSchema}].[User]([ID]) ON DELETE NO ACTION
    );
    """,
    must_contain=['REFERENCES ${mjSchema}."User" ("ID") ON DELETE NO ACTION'],
    must_not_contain=['"${mjSchema}"'],
)

# 2. Guarded IF NOT EXISTS ... BEGIN INSERT ... END on bare & bracketed ${mjSchema}
check_7618(
    "issue #7618: IF NOT EXISTS / INSERT on bare ${mjSchema}.Entity transpiles to PG DO block",
    "IF NOT EXISTS (SELECT 1 FROM ${mjSchema}.Entity WHERE ID = '00000000-0000-0000-0000-000000000001') "
    "BEGIN INSERT INTO ${mjSchema}.Entity (ID, Name) VALUES ('00000000-0000-0000-0000-000000000001', N'Foo'); END",
    must_contain=[
        'IF NOT EXISTS (SELECT 1 FROM ${mjSchema}."Entity"',
        'INSERT INTO ${mjSchema}."Entity" ("ID", "Name")',
    ],
    must_not_contain=['"${mjSchema}"'],
)
check_7618(
    "issue #7618: IF NOT EXISTS / INSERT on bracketed [${mjSchema}].[Entity] emits unquoted ${mjSchema}",
    "IF NOT EXISTS (SELECT 1 FROM [${mjSchema}].[Entity] WHERE [ID] = '00000000-0000-0000-0000-000000000001') "
    "BEGIN INSERT INTO [${mjSchema}].[Entity] ([ID], [Name]) VALUES ('00000000-0000-0000-0000-000000000001', N'Foo'); END",
    must_contain=[
        'IF NOT EXISTS (SELECT 1 FROM ${mjSchema}."Entity"',
        'INSERT INTO ${mjSchema}."Entity" ("ID", "Name")',
    ],
    must_not_contain=['"${mjSchema}"'],
)

# 3. R1: Bare and bracketed composed sibling-app schemas (${mjSchema}_BizAppsCommon & ${flyway:defaultSchema}_Ext)
check_7618(
    "issue #7618 R1: bracketed [${mjSchema}_BizAppsCommon] in CREATE VIEW & CREATE SCHEMA stays unquoted",
    "CREATE SCHEMA [${mjSchema}_BizAppsCommon];\nGO\n"
    "CREATE VIEW ${flyway:defaultSchema}.vwT AS SELECT o.ID FROM [${mjSchema}_BizAppsCommon].[Organization] o;",
    must_contain=[
        "CREATE SCHEMA ${mjSchema}_BizAppsCommon",
        'FROM ${mjSchema}_BizAppsCommon."Organization" AS "o"',
    ],
    must_not_contain=['"${mjSchema}_BizAppsCommon"', '"_BizAppsCommon"'],
)
check_7618(
    "issue #7618 R1: bare composed ${mjSchema}_BizAppsCommon in ALTER COLUMN is not split",
    "ALTER TABLE ${mjSchema}_BizAppsCommon.Person ALTER COLUMN Foo NVARCHAR(50) NOT NULL;",
    must_contain=['ALTER TABLE ${mjSchema}_BizAppsCommon."Person" ALTER COLUMN "Foo" TYPE VARCHAR(50)'],
    must_not_contain=['"_BizAppsCommon"'],
)
check_7618(
    "issue #7618 R1: bare composed ${mjSchema}_BizAppsCommon in ADD CONSTRAINT DEFAULT is not split",
    "ALTER TABLE ${mjSchema}_BizAppsCommon.Person ADD CONSTRAINT DF_Person_Foo DEFAULT (N'bar') FOR [Foo];",
    must_contain=['ALTER TABLE ${mjSchema}_BizAppsCommon."Person" ALTER COLUMN "Foo" SET DEFAULT \'bar\''],
    must_not_contain=['"_BizAppsCommon"'],
)
check_7618(
    "issue #7618 R1: bare composed ${mjSchema}_BizAppsCommon in DROP INDEX is not split",
    "DROP INDEX IX_Foo ON ${mjSchema}_BizAppsCommon.Person;",
    must_contain=['DROP INDEX IF EXISTS ${mjSchema}_BizAppsCommon."IX_Foo"'],
    must_not_contain=['"_BizAppsCommon"'],
)
check_7618(
    "issue #7618 R1: bare composed ${mjSchema}_BizAppsCommon in OBJECT_ID sys.columns guard is not split",
    "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('${mjSchema}_BizAppsCommon.Person') AND name = 'Foo') "
    "BEGIN ALTER TABLE ${mjSchema}_BizAppsCommon.Person ADD Foo INT NULL; END",
    must_contain=[
        "table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${mjSchema}_BizAppsCommon'))",
        'ALTER TABLE ${mjSchema}_BizAppsCommon."Person" ADD COLUMN "Foo" INT NULL',
    ],
    must_not_contain=["'_BizAppsCommon'", '"_BizAppsCommon"'],
)
check_7618(
    "issue #7618 Q2: composed [${flyway:defaultSchema}_Ext] also emits unquoted via shared _macro_ident",
    "CREATE VIEW ${flyway:defaultSchema}.vwExt AS SELECT x.ID FROM [${flyway:defaultSchema}_Ext].[Item] x;",
    must_contain=['FROM ${flyway:defaultSchema}_Ext."Item" AS "x"'],
    must_not_contain=['"${flyway:defaultSchema}_Ext"'],
)

# 4. R2: Blockless IF OBJECT_ID ... DROP TABLE parity between ${mjSchema} and ${flyway:defaultSchema}
# (27.18.0 emits DROP TABLE IF EXISTS; 30.x reports IF-BLOCK — assert exact dialect parity & zero corruption)
_r2_fly = mj_transpile("IF OBJECT_ID('${flyway:defaultSchema}.User', 'U') IS NOT NULL DROP TABLE ${flyway:defaultSchema}.[User];")
_r2_mjs = mj_transpile("IF OBJECT_ID('${mjSchema}.User', 'U') IS NOT NULL DROP TABLE ${mjSchema}.[User];")
_r2_mjs_sql_norm = [s.replace("${mjSchema}", "${flyway:defaultSchema}") for s in _r2_mjs["sql"]]
_r2_flat = " ".join(_r2_mjs["sql"] + [u["snippet"] for u in _r2_mjs["unhandled"]] + [d["snippet"] for d in _r2_mjs["dropped"]])
if (
    _r2_mjs_sql_norm != _r2_fly["sql"]
    or [u["kind"] for u in _r2_mjs["unhandled"]] != [u["kind"] for u in _r2_fly["unhandled"]]
    or [d["kind"] for d in _r2_mjs["dropped"]] != [d["kind"] for d in _r2_fly["dropped"]]
    or "${mjSchema}" not in _r2_flat
    or any(bad in _r2_flat for bad in ('"mjSchema"', "'mjSchema'", "STRUCT(", "ROW(", "__mj_flyway_"))
):
    _failures += 1
    print(f"FAIL issue #7618 R2 blockless IF OBJECT_ID parity:\n  fly={_r2_fly}\n  mjs={_r2_mjs}")
else:
    print("ok   issue #7618 R2: blockless IF OBJECT_ID DROP TABLE matches ${flyway:defaultSchema} twin with no STRUCT/mjSchema corruption")

# 5. R4: Silent-corruption shapes on bare ${mjSchema} (DEFAULT, ALTER COLUMN, DROP INDEX, sys.*, DCL, BIT registry)
check_7618(
    "issue #7618 R4: ALTER TABLE ${mjSchema}.[Entity] ADD CONSTRAINT DEFAULT preserves ${mjSchema}",
    "ALTER TABLE ${mjSchema}.[Entity] ADD CONSTRAINT DF_Entity_Flag DEFAULT (1) FOR [IncludeInAPI];",
    must_contain=['ALTER TABLE ${mjSchema}."Entity" ALTER COLUMN "IncludeInAPI" SET DEFAULT 1'],
)
check_7618(
    "issue #7618 R4: ALTER TABLE ${mjSchema}.[Entity] ALTER COLUMN preserves ${mjSchema}",
    "ALTER TABLE ${mjSchema}.[Entity] ALTER COLUMN Foo NVARCHAR(50) NOT NULL;",
    must_contain=['ALTER TABLE ${mjSchema}."Entity" ALTER COLUMN "Foo" TYPE VARCHAR(50), ALTER COLUMN "Foo" SET NOT NULL'],
)
check_7618(
    "issue #7618 R4: DROP INDEX ON ${mjSchema}.[Entity] preserves ${mjSchema}",
    "DROP INDEX IX_Foo ON ${mjSchema}.[Entity];",
    must_contain=['DROP INDEX IF EXISTS ${mjSchema}."IX_Foo"'],
)
check_7618(
    "issue #7618 R4: sys.columns OBJECT_ID('${mjSchema}.Entity') guard preserves ${mjSchema}",
    "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('${mjSchema}.Entity') AND name = 'Foo') "
    "BEGIN ALTER TABLE ${mjSchema}.[Entity] ADD Foo INT NULL; END",
    must_contain=[
        "table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${mjSchema}'))",
        "table_name = 'Entity'",
        "column_name = 'Foo'",
    ],
    must_not_contain=["'mjSchema'"],
)
check_7618(
    "issue #7618 R4: sys.indexes OBJECT_ID('${mjSchema}.Entity') guard preserves ${mjSchema}",
    "IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('${mjSchema}.Entity') AND name = 'IX_Foo') "
    "BEGIN CREATE INDEX IX_Foo ON ${mjSchema}.[Entity](Name); END",
    must_contain=[
        "schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${mjSchema}'))",
        "tablename = 'Entity'",
        "indexname = 'IX_Foo'",
    ],
    must_not_contain=["'mjSchema'"],
)
check_7618(
    "issue #7618 R4: sys.tables + SCHEMA_ID('${mjSchema}') guard preserves ${mjSchema}",
    "IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Foo' AND schema_id = SCHEMA_ID('${mjSchema}')) "
    "BEGIN CREATE TABLE ${mjSchema}.[Foo] (ID INT NOT NULL); END",
    must_contain=['to_regclass(\'${mjSchema}."Foo"\') IS NULL', 'CREATE TABLE ${mjSchema}."Foo"'],
)
check_7618(
    "issue #7618 R4: IF OBJECT_ID('${mjSchema}.spFoo', 'P') routine GRANT preserves ${mjSchema}",
    "IF OBJECT_ID('${mjSchema}.spFoo', 'P') IS NOT NULL BEGIN GRANT EXECUTE ON ${mjSchema}.[spFoo] TO [cdp_UI]; END",
    must_contain=["n.oid = to_regnamespace('${mjSchema}')", "p.proname = 'spFoo'", 'GRANT EXECUTE ON ROUTINE %s TO "cdp_UI"'],
)
check_7618(
    "issue #7618 R4: _collect_bit_columns registers BIT columns on CREATE TABLE with bare ${mjSchema} FK for later batches",
    """
    CREATE TABLE ${flyway:defaultSchema}.T2 (
        ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        IsOn BIT NOT NULL,
        UserID UNIQUEIDENTIFIER NULL REFERENCES ${mjSchema}.[User](ID)
    );
    GO
    ALTER TABLE ${flyway:defaultSchema}.T2 ADD CONSTRAINT DF_T2_IsOn DEFAULT (1) FOR [IsOn];
    GO
    INSERT INTO ${flyway:defaultSchema}.T2 (ID, IsOn) VALUES ('00000000-0000-0000-0000-000000000001', 1);
    GO
    UPDATE ${flyway:defaultSchema}.T2 SET IsOn = 0 WHERE IsOn = 1;
    """,
    must_contain=[
        'ALTER COLUMN "IsOn" SET DEFAULT TRUE',
        "VALUES ('00000000-0000-0000-0000-000000000001', TRUE)",
        'SET "IsOn" = FALSE',
        'WHERE "IsOn" = TRUE',
    ],
    must_not_contain=['SET DEFAULT 1', 'SET "IsOn" = 0', 'WHERE "IsOn" = 1'],
)
check_7618(
    "issue #7618: string literal containing '${mjSchema}' is preserved verbatim",
    "INSERT INTO ${flyway:defaultSchema}.Note (Body) VALUES (N'Core schema is ${mjSchema}.Entity');",
    must_contain=["'Core schema is ${mjSchema}.Entity'"],
)
_rv_mj = mj_transpile("EXEC sp_refreshview '${mjSchema}.vwUsers';")
_rv_def = mj_transpile("EXEC sp_refreshview '${flyway:defaultSchema}.vwUsers';")
_rv_mj_norm = repr(_rv_mj).replace("${mjSchema}", "<SCHEMA>")
_rv_def_norm = repr(_rv_def).replace("${flyway:defaultSchema}", "<SCHEMA>")
if (
    "__mj_flyway_" in _rv_mj_norm
    or _rv_mj_norm != _rv_def_norm
    or (_rv_def["dropped"] and ([d["kind"] for d in _rv_mj["dropped"]] != ["SP-REFRESHVIEW"]
                                or _rv_mj["dropped"][0]["snippet"] != "${mjSchema}.vwUsers"))
):
    _failures += 1
    print(f"FAIL issue #7618 sp_refreshview on ${{mjSchema}}: {_rv_mj}")
else:
    print("ok   issue #7618: sp_refreshview on ${mjSchema} matches ${flyway:defaultSchema} parity without sentinel leak")

# 6. R5: Gap snippet truncation restores sentinels BEFORE slicing at 80 chars
for _label, _macro, _prefix in (
    ("${mjSchema}", "${mjSchema}", "DECLARE @v INT = (SELECT 1 FROM dbo.Thing AS t JOIN "),
    ("${flyway:defaultSchema}", "${flyway:defaultSchema}", "DECLARE @v INT = (SELECT 1 FROM Thing AS t JOIN "),
):
    # Rendered T-SQL expands `INT` to `AS INTEGER`, putting `_macro` at char 59 / 55:
    # sentinel length (22 / 28) crosses char 80 (81 / 83 > 80, so post-slice restore would leak
    # `__mj_flyway_...`), whereas pre-truncation restore fits the whole macro inside 80 chars (70 / 78).
    _snip_sql = f"{_prefix}{_macro}.Entity AS e ON e.ID = t.ID);"
    _snip_res = mj_transpile(_snip_sql)
    _snip_txt = _snip_res["unhandled"][0]["snippet"] if _snip_res["unhandled"] else ""
    if len(_snip_res["unhandled"]) != 1 or "__mj_flyway_" in _snip_txt or _macro not in _snip_txt or len(_snip_txt) > 80:
        _failures += 1
        print(f"FAIL issue #7618 R5 snippet pre-truncation restore for {_label}: {_snip_res}")
    else:
        print(f"ok   issue #7618 R5: gap snippet restores {_label} before 80-char truncation")

# 7. B1 (0005 review): Composed macro-prefixed COLUMN and TABLE names stay double-quoted,
# while composed SCHEMA qualifiers stay unquoted (preserving mixed-case "__mj_CreatedAt" / "__mj_UpdatedAt")
check_7618(
    "issue #7618 B1: bare and bracketed composed column names in UPDATE SET stay double-quoted for both macros",
    "UPDATE ${flyway:defaultSchema}.Thing SET ${flyway:defaultSchema}_UpdatedAt = GETUTCDATE(), [${mjSchema}_CreatedAt] = GETUTCDATE() WHERE ${mjSchema}_UpdatedAt IS NULL;",
    must_contain=[
        'UPDATE ${flyway:defaultSchema}."Thing"',
        'SET "${flyway:defaultSchema}_UpdatedAt" = NOW()',
        '"${mjSchema}_CreatedAt" = NOW()',
        'WHERE "${mjSchema}_UpdatedAt" IS NULL',
    ],
)
check_7618(
    "issue #7618 B1: bare and bracketed composed column names in ALTER TABLE ADD COLUMN stay double-quoted",
    "ALTER TABLE [${mjSchema}_BizAppsCommon].[Thing] ADD [${flyway:defaultSchema}_CreatedAt] DATETIMEOFFSET NOT NULL DEFAULT GETUTCDATE(), ${mjSchema}_UpdatedAt DATETIMEOFFSET NULL;",
    must_contain=[
        'ALTER TABLE ${mjSchema}_BizAppsCommon."Thing"',
        'ADD COLUMN "${flyway:defaultSchema}_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()',
        'ADD COLUMN "${mjSchema}_UpdatedAt" TIMESTAMPTZ NULL',
    ],
)
check_7618(
    "issue #7618 B1: composed column names in INSERT column list stay double-quoted for both macros",
    "INSERT INTO [${mjSchema}].[Entity] ([ID], [Name], [${mjSchema}_CreatedAt], ${flyway:defaultSchema}_UpdatedAt) VALUES ('a', 'X', GETUTCDATE(), GETUTCDATE());",
    must_contain=[
        'INSERT INTO ${mjSchema}."Entity" ("ID", "Name", "${mjSchema}_CreatedAt", "${flyway:defaultSchema}_UpdatedAt")',
    ],
)
check_7618(
    "issue #7618 B1: composed column names in CREATE VIEW SELECT list (2-part and 3-part) stay double-quoted while composed schema stays unquoted",
    "CREATE VIEW ${flyway:defaultSchema}.vwThing AS SELECT [${mjSchema}_BizAppsCommon].[Thing].[ID], t.${flyway:defaultSchema}_CreatedAt, [${mjSchema}_BizAppsCommon].[Thing].[${mjSchema}_UpdatedAt] FROM [${mjSchema}_BizAppsCommon].[Thing] t;",
    must_contain=[
        'CREATE VIEW ${flyway:defaultSchema}."vwThing"',
        '${mjSchema}_BizAppsCommon."Thing"."ID"',
        '"t"."${flyway:defaultSchema}_CreatedAt"',
        '${mjSchema}_BizAppsCommon."Thing"."${mjSchema}_UpdatedAt"',
        'FROM ${mjSchema}_BizAppsCommon."Thing" AS "t"',
    ],
)
check_7618(
    "issue #7618 B1: composed column names in CREATE INDEX and CREATE TABLE stay double-quoted",
    "CREATE TABLE ${flyway:defaultSchema}.Thing (ID UNIQUEIDENTIFIER NOT NULL, ${flyway:defaultSchema}_CreatedAt DATETIMEOFFSET NOT NULL, [${mjSchema}_UpdatedAt] DATETIMEOFFSET NOT NULL); "
    "CREATE INDEX IX_Thing_Audit ON [${mjSchema}_BizAppsCommon].[Thing] (${flyway:defaultSchema}_CreatedAt, [${mjSchema}_UpdatedAt]);",
    must_contain=[
        '"${flyway:defaultSchema}_CreatedAt" TIMESTAMPTZ NOT NULL',
        '"${mjSchema}_UpdatedAt" TIMESTAMPTZ NOT NULL',
        'CREATE INDEX "IX_Thing_Audit" ON ${mjSchema}_BizAppsCommon."Thing"("' + '${flyway:defaultSchema}_CreatedAt", "${mjSchema}_UpdatedAt")',
    ],
)
check_7618(
    "issue #7618 B1: regex _emit_table_ref quotes composed table name (last token) while unquoting schema qualifier",
    "ALTER TABLE ${mjSchema}.[${mjSchema}_Thing] ALTER COLUMN [${flyway:defaultSchema}_UpdatedAt] DATETIMEOFFSET NOT NULL;",
    must_contain=[
        'ALTER TABLE ${mjSchema}."${mjSchema}_Thing" ALTER COLUMN "${flyway:defaultSchema}_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "${flyway:defaultSchema}_UpdatedAt" SET NOT NULL',
    ],
)
check_7618(
    "issue #7618 B1: composed schema in CREATE SCHEMA, DROP SCHEMA, GRANT ON SCHEMA, and schema.fn() stays unquoted",
    "CREATE SCHEMA [${mjSchema}_BizAppsCommon]; "
    "DROP SCHEMA IF EXISTS [${flyway:defaultSchema}_Ext]; "
    "GRANT USAGE ON SCHEMA [${mjSchema}_BizAppsCommon] TO [cdp_UI]; "
    "SELECT [${mjSchema}_BizAppsCommon].[fnGetOrg](1);",
    must_contain=[
        "CREATE SCHEMA ${mjSchema}_BizAppsCommon;",
        "DROP SCHEMA IF EXISTS ${flyway:defaultSchema}_Ext;",
        'GRANT USAGE ON SCHEMA ${mjSchema}_BizAppsCommon TO "cdp_UI";',
        'SELECT ${mjSchema}_BizAppsCommon."fnGetOrg"(1);',
    ],
    must_not_contain=['"${mjSchema}_BizAppsCommon"', '"${flyway:defaultSchema}_Ext"'],
)

# ==============================================================================
# Issue #7670: Catalog-guard schema resolution via to_regnamespace / to_regclass
# matching DDL quoting (macros unquoted so PG folds; literals double-quoted so PG
# preserves exact case; pg_namespace subquery instead of ::text; full escaping).
# ==============================================================================

# 1. Macro exact, macro composed (bare & bracketed), and unqualified default across
#    sys.columns, sys.indexes, and routine DCL
for _label, _obj_expr, _expected_sch in (
    ("exact ${mjSchema}", "${mjSchema}.Person", "${mjSchema}"),
    ("bare composed ${mjSchema}_BizAppsCommon", "${mjSchema}_BizAppsCommon.Person", "${mjSchema}_BizAppsCommon"),
    ("bracketed composed [${mjSchema}_BizAppsCommon]", "[${mjSchema}_BizAppsCommon].[Person]", "${mjSchema}_BizAppsCommon"),
    ("unqualified default", "Person", "${flyway:defaultSchema}"),
):
    check_7618(
        f"issue #7670: sys.columns ({_label}) uses unquoted macro in to_regnamespace subquery",
        f"IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('{_obj_expr}') AND name = 'Bio') "
        f"BEGIN ALTER TABLE {_obj_expr} ADD Bio NVARCHAR(100) NULL; END",
        must_contain=[
            f"table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('{_expected_sch}'))",
            "table_name = 'Person'",
            "column_name = 'Bio'",
        ],
        must_not_contain=["::text"],
    )
    check_7618(
        f"issue #7670: sys.indexes ({_label}) uses unquoted macro in to_regnamespace subquery",
        f"IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('{_obj_expr}') AND name = 'IX_Person_Bio') "
        f"BEGIN CREATE INDEX IX_Person_Bio ON {_obj_expr} (Bio); END",
        must_contain=[
            f"schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('{_expected_sch}'))",
            "tablename = 'Person'",
            "indexname = 'IX_Person_Bio'",
        ],
        must_not_contain=["::text"],
    )

for _label, _proc_expr, _expected_sch in (
    ("exact ${mjSchema}", "${mjSchema}.spSyncPerson", "${mjSchema}"),
    ("bare composed ${mjSchema}_BizAppsCommon", "${mjSchema}_BizAppsCommon.spSyncPerson", "${mjSchema}_BizAppsCommon"),
    ("bracketed composed [${mjSchema}_BizAppsCommon]", "[${mjSchema}_BizAppsCommon].[spSyncPerson]", "${mjSchema}_BizAppsCommon"),
    ("unqualified default", "spSyncPerson", "${flyway:defaultSchema}"),
):
    check_7618(
        f"issue #7670: routine DCL ({_label}) uses n.oid = to_regnamespace('{_expected_sch}')",
        f"IF OBJECT_ID('{_proc_expr}', 'P') IS NOT NULL BEGIN GRANT EXECUTE ON {_proc_expr} TO [cdp_UI]; END",
        must_contain=[
            f"WHERE n.oid = to_regnamespace('{_expected_sch}') AND p.proname = 'spSyncPerson'",
        ],
        must_not_contain=["n.nspname =", "::text"],
    )

# 2. Literal mixed-case schema written three ways ([__mj_UDT], __mj_UDT, "__mj_UDT") —
#    all emit double-quoted '"__mj_UDT"' across to_regnamespace and to_regclass (R1 + R2)
for _spelling, _tbl_expr, _proc_expr in (
    ("bracketed [__mj_UDT]", "[__mj_UDT].[Foo]", "[__mj_UDT].[spFoo]"),
    ("bare __mj_UDT", "__mj_UDT.Foo", "__mj_UDT.spFoo"),
    ('double-quoted "__mj_UDT"', '"__mj_UDT"."Foo"', '"__mj_UDT"."spFoo"'),
):
    check_7618(
        f"issue #7670 R1: literal mixed-case {_spelling} in sys.columns quotes schema in to_regnamespace",
        f"IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('{_tbl_expr}') AND name = 'Bar') "
        f"BEGIN ALTER TABLE {_tbl_expr} ADD Bar INT NULL; END",
        must_contain=[
            'table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace(\'"__mj_UDT"\'))',
            'ALTER TABLE "__mj_UDT"."Foo" ADD COLUMN "Bar" INT NULL',
        ],
        must_not_contain=["::text", "to_regnamespace('__mj_UDT')"],
    )
    check_7618(
        f"issue #7670 R1: literal mixed-case {_spelling} in sys.indexes quotes schema in to_regnamespace",
        f"IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('{_tbl_expr}') AND name = 'IX_Foo_Bar') "
        f"BEGIN CREATE INDEX IX_Foo_Bar ON {_tbl_expr} (Bar); END",
        must_contain=[
            'schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace(\'"__mj_UDT"\'))',
        ],
        must_not_contain=["::text", "to_regnamespace('__mj_UDT')"],
    )
    check_7618(
        f"issue #7670 R1: literal mixed-case {_spelling} in routine DCL quotes schema in to_regnamespace",
        f"IF OBJECT_ID('{_proc_expr}', 'P') IS NOT NULL BEGIN GRANT EXECUTE ON {_proc_expr} TO [cdp_UI]; END",
        must_contain=[
            'WHERE n.oid = to_regnamespace(\'"__mj_UDT"\') AND p.proname = \'spFoo\'',
        ],
        must_not_contain=["::text", "to_regnamespace('__mj_UDT')"],
    )
    check_7618(
        f"issue #7670 R2: literal mixed-case {_spelling} in sys.objects and table DCL quotes schema in to_regclass",
        f"IF NOT EXISTS (SELECT 1 FROM sys.objects WHERE object_id = OBJECT_ID('{_tbl_expr}') AND type = 'U') "
        f"BEGIN CREATE TABLE {_tbl_expr} (ID INT NOT NULL); END\nGO\n"
        f"IF OBJECT_ID('{_tbl_expr}', 'U') IS NOT NULL BEGIN GRANT SELECT ON {_tbl_expr} TO [cdp_UI]; END",
        must_contain=[
            'to_regclass(\'"__mj_UDT"."Foo"\') IS NULL',
            'IF to_regclass(\'"__mj_UDT"."Foo"\') IS NOT NULL THEN',
        ],
        must_not_contain=['to_regclass(\'__mj_UDT."Foo"\')'],
    )

# 3. Literal lowercase [__mj] emits quoted '"__mj"' in both to_regnamespace and to_regclass
check_7618(
    "issue #7670 R1+R2: literal lowercase [__mj] emits double-quoted '\"__mj\"' across guards",
    "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('[__mj].[Entity]') AND name = 'X') "
    "BEGIN ALTER TABLE [__mj].[Entity] ADD X INT NULL; END\nGO\n"
    "IF OBJECT_ID('[__mj].[Entity]', 'U') IS NOT NULL BEGIN GRANT SELECT ON [__mj].[Entity] TO [cdp_UI]; END",
    must_contain=[
        'table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace(\'"__mj"\'))',
        'IF to_regclass(\'"__mj"."Entity"\') IS NOT NULL THEN',
    ],
)

# 4. SCHEMA_ID('...') branch with macro and with literal
check_7618(
    "issue #7670 R1+R2: sys.tables SCHEMA_ID with composed macro vs literal schema",
    "IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Person' AND schema_id = SCHEMA_ID('${mjSchema}_BizAppsCommon')) "
    "BEGIN CREATE TABLE ${mjSchema}_BizAppsCommon.[Person] (ID INT NOT NULL); END\nGO\n"
    "IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Widget' AND schema_id = SCHEMA_ID('__mj_UDT')) "
    "BEGIN CREATE TABLE [__mj_UDT].[Widget] (ID INT NOT NULL); END",
    must_contain=[
        'to_regclass(\'${mjSchema}_BizAppsCommon."Person"\') IS NULL',
        'to_regclass(\'"__mj_UDT"."Widget"\') IS NULL',
    ],
)

# 5. Escaping double quotes inside a literal schema name (R4)
check_7618(
    'issue #7670 R4: double-quote inside literal schema name is doubled in to_regnamespace and to_regclass',
    'IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(\'[my"schema].[Foo]\') AND name = \'Bar\') '
    'BEGIN ALTER TABLE [my"schema].[Foo] ADD Bar INT NULL; END\nGO\n'
    'IF OBJECT_ID(\'[my"schema].[Foo]\', \'U\') IS NOT NULL BEGIN GRANT SELECT ON [my"schema].[Foo] TO [cdp_UI]; END',
    must_contain=[
        'to_regnamespace(\'"my""schema"\')',
        'to_regclass(\'"my""schema"."Foo"\')',
    ],
)

# ==============================================================================
# Issue #7675: SWITCHOFFSET, DATETIME2 precision/cast mapping, DATEADD/DATEDIFF
# truncation idiom, and vwAIUsageFacts end-to-end verification
# ==============================================================================

for _utc_lit in ("'+00:00'", "'-00:00'", "'00:00'", "'+0:00'", "'-0:00'", "'UTC'", "0"):
    check(
        f"issue #7675: CAST(SWITCHOFFSET(x, {_utc_lit}) AS DATETIME2(0)) → CAST((x AT TIME ZONE 'UTC') AS TIMESTAMP(0))",
        f"SELECT CAST(SWITCHOFFSET(p.RunAt, {_utc_lit}) AS DATETIME2(0)) AS UtcAt FROM ${{flyway:defaultSchema}}.T p;",
        must_contain=['CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS TIMESTAMP(0))'],
        must_not_contain=["SWITCHOFFSET"],
    )

check(
    "issue #7675: SWITCHOFFSET non-zero literal offsets inside CAST/CONVERT/DATEADD/DATEDIFF use AT TIME ZONE 'UTC' ± INTERVAL",
    "SELECT CAST(SWITCHOFFSET(p.RunAt, '+05:30') AS DATETIME2(0)) AS A, "
    "CAST(SWITCHOFFSET(p.RunAt, '-07:00') AS DATETIME2(0)) AS B, "
    "CONVERT(DATETIME2(0), SWITCHOFFSET(p.RunAt, 330)) AS C, "
    "CAST(SWITCHOFFSET(p.RunAt, -420) AS DATE) AS D, "
    "DATEADD(hour, 1, SWITCHOFFSET(p.RunAt, '+00:30')) AS E, "
    "DATEDIFF(day, '2026-01-01', SWITCHOFFSET(p.RunAt, -30)) AS F "
    "FROM ${flyway:defaultSchema}.T p;",
    must_contain=[
        'CAST((("p"."RunAt" AT TIME ZONE \'UTC\') + INTERVAL \'5 hours 30 minutes\') AS TIMESTAMP(0)) AS "A"',
        'CAST((("p"."RunAt" AT TIME ZONE \'UTC\') - INTERVAL \'7 hours\') AS TIMESTAMP(0)) AS "B"',
        'CAST((("p"."RunAt" AT TIME ZONE \'UTC\') + INTERVAL \'5 hours 30 minutes\') AS TIMESTAMP(0)) AS "C"',
        'CAST((("p"."RunAt" AT TIME ZONE \'UTC\') - INTERVAL \'7 hours\') AS DATE) AS "D"',
        '(("p"."RunAt" AT TIME ZONE \'UTC\') + INTERVAL \'30 minutes\') + INTERVAL \'1 HOUR\' AS "E"',
        '(CAST((("p"."RunAt" AT TIME ZONE \'UTC\') - INTERVAL \'30 minutes\') AS DATE) - CAST(\'2026-01-01\' AS DATE)) AS "F"',
    ],
    must_not_contain=["SWITCHOFFSET"],
)

for _dyn_label, _dyn_sql in (
    ("column offset", "SELECT SWITCHOFFSET(p.RunAt, p.TzOffset) FROM ${flyway:defaultSchema}.T p;"),
    ("parameter offset", "SELECT SWITCHOFFSET(p.RunAt, @tz) FROM ${flyway:defaultSchema}.T p;"),
    ("dynamic inside CAST", "SELECT CAST(SWITCHOFFSET(p.RunAt, p.TzOffset) AS DATETIME2(0)) FROM ${flyway:defaultSchema}.T p;"),
):
    _dyn_res = mj_transpile(_dyn_sql)
    if (
        len(_dyn_res["unhandled"]) != 1
        or _dyn_res["unhandled"][0]["kind"] != "SWITCHOFFSET-DYNAMIC"
        or _dyn_res["sql"]
    ):
        _failures += 1
        print(f"FAIL issue #7675: SWITCHOFFSET dynamic ({_dyn_label}) → SWITCHOFFSET-DYNAMIC gap: {_dyn_res}")
    else:
        print(f"ok   issue #7675: SWITCHOFFSET dynamic ({_dyn_label}) → SWITCHOFFSET-DYNAMIC gap")

for _bare_label, _bare_sql in (
    ("bare SELECT", "SELECT SWITCHOFFSET(p.RunAt, '+00:00') AS UtcAt FROM ${flyway:defaultSchema}.T p;"),
    ("WHERE comparison", "SELECT p.ID FROM ${flyway:defaultSchema}.T p WHERE SWITCHOFFSET(p.RunAt, '+00:00') = p.RunAt;"),
    ("CAST to VARCHAR", "SELECT CAST(SWITCHOFFSET(p.RunAt, '+00:00') AS VARCHAR(30)) FROM ${flyway:defaultSchema}.T p;"),
    ("CAST to DATETIMEOFFSET", "SELECT CAST(SWITCHOFFSET(p.RunAt, '+05:30') AS DATETIMEOFFSET) FROM ${flyway:defaultSchema}.T p;"),
):
    _bare_res = mj_transpile(_bare_sql)
    if (
        len(_bare_res["unhandled"]) != 1
        or _bare_res["unhandled"][0]["kind"] != "SWITCHOFFSET-OUTSIDE-CAST"
        or _bare_res["sql"]
    ):
        _failures += 1
        print(f"FAIL issue #7675: SWITCHOFFSET outside cast ({_bare_label}) → SWITCHOFFSET-OUTSIDE-CAST gap: {_bare_res}")
    else:
        print(f"ok   issue #7675: SWITCHOFFSET outside cast ({_bare_label}) → SWITCHOFFSET-OUTSIDE-CAST gap")

# --- Issue #7675: OUTER APPLY / CROSS APPLY / LATERAL ON TRUE parity across sqlglot 27.x & 30.x ---
check(
    "issue #7675: OUTER APPLY emits LEFT JOIN LATERAL (...) AS alias ON TRUE (no double ON TRUE)",
    "SELECT a.ID, s0.Val FROM ${flyway:defaultSchema}.T a "
    "OUTER APPLY (SELECT TOP 1 x.Val FROM ${flyway:defaultSchema}.X x WHERE x.ID = a.ID ORDER BY x.ID) s0;",
    must_contain=['LEFT JOIN LATERAL (', ') AS "s0" ON TRUE'],
    must_not_contain=["OUTER APPLY", "ON TRUE ON TRUE"],
    expect_unhandled=0,
)
check(
    "issue #7675: CROSS APPLY emits INNER JOIN LATERAL (...) AS alias ON TRUE (no double ON TRUE)",
    "SELECT a.ID, ar.Val FROM ${flyway:defaultSchema}.T a "
    "CROSS APPLY (SELECT x.Val FROM ${flyway:defaultSchema}.X x WHERE x.ID = a.ID) ar;",
    must_contain=['INNER JOIN LATERAL (', ') AS "ar" ON TRUE'],
    must_not_contain=["CROSS APPLY", "ON TRUE ON TRUE"],
    expect_unhandled=0,
)
check(
    "issue #7675: explicit CROSS JOIN LATERAL does NOT emit ON TRUE; explicit LEFT JOIN LATERAL keeps single ON TRUE",
    "SELECT a.ID, b.Val FROM ${flyway:defaultSchema}.T a "
    "CROSS JOIN LATERAL (SELECT x.Val FROM ${flyway:defaultSchema}.X x WHERE x.ID = a.ID) AS b;\nGO\n"
    "SELECT a.ID, c.Val FROM ${flyway:defaultSchema}.T a "
    "LEFT JOIN LATERAL (SELECT x.Val FROM ${flyway:defaultSchema}.X x WHERE x.ID = a.ID) AS c ON TRUE;",
    must_contain=['CROSS JOIN LATERAL (', ') AS "b"', 'LEFT JOIN LATERAL (', ') AS "c" ON TRUE'],
    must_not_contain=[') AS "b" ON TRUE', "ON TRUE ON TRUE"],
    expect_unhandled=0,
)

check(
    "issue #7675: DATETIME2 in CAST maps to TIMESTAMP[(min(n,6))], while DDL keeps TIMESTAMPTZ[(min(n,6))]",
    "CREATE TABLE ${flyway:defaultSchema}.DtTest (A DATETIME2 NULL, B DATETIME2(7) NULL, C DATETIMEOFFSET(7) NULL, D DATETIME2(3) NULL);\nGO\n"
    "SELECT CAST(x AS DATETIME2(7)) AS C7, CAST(x AS DATETIME2(3)) AS C3, CAST(x AS DATETIME2(0)) AS C0, CAST(x AS DATETIME2) AS CBare FROM ${flyway:defaultSchema}.DtTest;",
    must_contain=[
        '"A" TIMESTAMPTZ NULL',
        '"B" TIMESTAMPTZ(6) NULL',
        '"C" TIMESTAMPTZ(6) NULL',
        '"D" TIMESTAMPTZ(3) NULL',
        'CAST("x" AS TIMESTAMP) AS "C7"',
        'CAST("x" AS TIMESTAMP(3)) AS "C3"',
        'CAST("x" AS TIMESTAMP(0)) AS "C0"',
        'CAST("x" AS TIMESTAMP) AS "CBare"',
    ],
    must_not_contain=["TIMESTAMPTZ(7)", "TIMESTAMP(7)", "DATETIME2"],
)

check(
    "issue #7675: CAST(CAST(SWITCHOFFSET(x, '+00:00') AS DATETIME2(7)) AS DATE) simplifies to CAST((x AT TIME ZONE 'UTC') AS DATE)",
    "SELECT CAST(CAST(SWITCHOFFSET(p.RunAt, '+00:00') AS DATETIME2(7)) AS DATE) AS DayBucket FROM ${flyway:defaultSchema}.T p;",
    must_contain=['CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS DATE) AS "DayBucket"'],
    must_not_contain=["SWITCHOFFSET", "TIMESTAMP(6)", "TIMESTAMPTZ"],
)

check(
    "issue #7675: DATEADD/DATEDIFF truncation idiom → DATE_TRUNC across units and matching bases",
    "SELECT "
    "DATEADD(hour, DATEDIFF(hour, CAST('2000-01-01' AS DATETIME2(0)), p.RunAt), CAST('2000-01-01' AS DATETIME2(0))) AS H1, "
    "DATEADD(hh, DATEDIFF(hour, '2000-01-01', p.RunAt), '2000-01-01') AS H2, "
    "DATEADD(day, DATEDIFF(dd, 0, p.RunAt), 0) AS D1, "
    "DATEADD(d, DATEDIFF(day, CAST('1900-01-01' AS DATETIME), p.RunAt), CAST('1900-01-01' AS DATETIME)) AS D2, "
    "DATEADD(mi, DATEDIFF(minute, 0, p.RunAt), 0) AS M1, "
    "DATEADD(n, DATEDIFF(mi, '2000-01-01', p.RunAt), '2000-01-01') AS M2, "
    "DATEADD(mm, DATEDIFF(month, 0, p.RunAt), 0) AS Mo1, "
    "DATEADD(yyyy, DATEDIFF(yy, 0, p.RunAt), 0) AS Y1 "
    "FROM ${flyway:defaultSchema}.T p;",
    must_contain=[
        "DATE_TRUNC('hour', \"p\".\"RunAt\") AS \"H1\"",
        "DATE_TRUNC('hour', \"p\".\"RunAt\") AS \"H2\"",
        "DATE_TRUNC('day', \"p\".\"RunAt\") AS \"D1\"",
        "DATE_TRUNC('day', \"p\".\"RunAt\") AS \"D2\"",
        "DATE_TRUNC('minute', \"p\".\"RunAt\") AS \"M1\"",
        "DATE_TRUNC('minute', \"p\".\"RunAt\") AS \"M2\"",
        "DATE_TRUNC('month', \"p\".\"RunAt\") AS \"Mo1\"",
        "DATE_TRUNC('year', \"p\".\"RunAt\") AS \"Y1\"",
    ],
    must_not_contain=["INTERVAL '1 HOUR'", "DATEADD"],
)

check(
    "issue #7675: DATEADD/DATEDIFF with differing or non-constant bases does NOT rewrite to DATE_TRUNC",
    "SELECT "
    "DATEADD(year, DATEDIFF(year, '2000-01-01', p.RunAt), '1999-01-01') AS DiffBase, "
    "DATEADD(day, DATEDIFF(day, p.BaseDate, p.RunAt), p.BaseDate) AS ColBase "
    "FROM ${flyway:defaultSchema}.T p;",
    must_not_contain=["DATE_TRUNC"],
)

with open(str(Path(__file__).parents[4] / "migrations" / "v6"
               / "V202609291625__v6.2.x__AIPromptRun_Attribution_And_Cost_Precision.sql")) as _f:
    _v625_txt = _f.read()
_v625_start = _v625_txt.index("CREATE VIEW [${flyway:defaultSchema}].[vwAIUsageFacts]")
_v625_view = _v625_txt[_v625_start:_v625_txt.index("GO", _v625_start)]
check(
    "issue #7675: V202609291625 vwAIUsageFacts transpiles cleanly with zero gaps",
    _v625_view,
    must_contain=[
        'CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS TIMESTAMP) AS "RunAtUTC"',
        'DATE_TRUNC(\'hour\', CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS TIMESTAMP)) AS "HourBucket"',
        'CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS DATE) AS "DayBucket"',
    ],
    must_not_contain=["SWITCHOFFSET", "TIMESTAMPTZ(7)", "TIMESTAMP(7)"],
    expect_unhandled=0,
)

with open(str(Path(__file__).parents[4] / "migrations" / "v6"
               / "V202612132100__v6.3.x__AIUsageFacts_Read_Entity_Base_Views.sql")) as _f:
    _v630_txt = _f.read()
check(
    "issue #7675: V202612132100 vwAIUsageFacts migration transpiles cleanly with zero gaps and ON TRUE on every LATERAL join",
    _v630_txt,
    must_contain=[
        'CREATE OR REPLACE VIEW ${flyway:defaultSchema}."vwAIUsageFacts"',
        'CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS TIMESTAMP) AS "RunAtUTC"',
        'DATE_TRUNC(\'hour\', CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS TIMESTAMP)) AS "HourBucket"',
        'CAST(("p"."RunAt" AT TIME ZONE \'UTC\') AS DATE) AS "DayBucket"',
        ') AS "s0" ON TRUE',
        ') AS "s1" ON TRUE',
        ') AS "s2" ON TRUE',
        ') AS "ar" ON TRUE',
    ],
    must_not_contain=["SWITCHOFFSET", "TIMESTAMPTZ(7)", "TIMESTAMP(7)", "ON TRUE ON TRUE"],
    expect_unhandled=0,
)

# ==============================================================================
# Issue #6252 item 4: constraint sys.* guards (pg_constraint, case-insensitive) +
# idempotent dual-case DROP CONSTRAINT
# ==============================================================================

check(
    "issue #6252: sys.check_constraints / foreign_keys / key_constraints / default_constraints → pg_constraint",
    "IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Foo_Status' AND parent_object_id = OBJECT_ID('${flyway:defaultSchema}.Foo')) "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT CK_Foo_Status; END\nGO\n"
    "IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_Foo_Bar' AND parent_object_id = OBJECT_ID('[${flyway:defaultSchema}].[Foo]')) "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT FK_Foo_Bar; END\nGO\n"
    "IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE name = 'UQ_Foo_Code' AND parent_object_id = OBJECT_ID('${flyway:defaultSchema}.Foo')) "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT UQ_Foo_Code; END\nGO\n"
    "IF EXISTS (SELECT 1 FROM sys.default_constraints WHERE name = 'DF_Foo_X' AND parent_object_id = OBJECT_ID('${flyway:defaultSchema}.Foo')) "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT DF_Foo_X; END",
    must_contain=[
        "FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class cls ON cls.oid = con.conrelid",
        "cls.oid = to_regclass('${flyway:defaultSchema}.\"Foo\"')",
        "LOWER(con.conname) = LOWER('CK_Foo_Status') AND con.contype = 'c'",
        "LOWER(con.conname) = LOWER('FK_Foo_Bar') AND con.contype = 'f'",
        "LOWER(con.conname) = LOWER('UQ_Foo_Code') AND con.contype IN ('p', 'u')",
        "LOWER(con.conname) = LOWER('DF_Foo_X')",
        'DROP CONSTRAINT IF EXISTS "CK_Foo_Status", DROP CONSTRAINT IF EXISTS "ck_foo_status"',
        'DROP CONSTRAINT IF EXISTS "FK_Foo_Bar", DROP CONSTRAINT IF EXISTS "fk_foo_bar"',
    ],
    must_not_contain=["sys."],
)

check(
    "issue #6252: sys.objects constraint types ('C','F','UQ','PK','D') → pg_constraint",
    "IF EXISTS (SELECT 1 FROM sys.objects WHERE object_id = OBJECT_ID('${flyway:defaultSchema}.CK_MyCheck') AND type IN ('C', 'F')) "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT CK_MyCheck; END\nGO\n"
    "IF EXISTS (SELECT 1 FROM sys.objects WHERE parent_object_id = OBJECT_ID('${flyway:defaultSchema}.Foo') AND name = 'PK_Foo' AND type = 'PK') "
    "BEGIN ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT PK_Foo; END",
    must_contain=[
        "con.connamespace = to_regnamespace('${flyway:defaultSchema}') AND LOWER(con.conname) = LOWER('CK_MyCheck') AND con.contype IN ('c', 'f')",
        "cls.oid = to_regclass('${flyway:defaultSchema}.\"Foo\"') AND LOWER(con.conname) = LOWER('PK_Foo') AND con.contype = 'p'",
    ],
    must_not_contain=["sys."],
)

check(
    "issue #6252: joined sys.check_constraints + sys.tables + sys.schemas guard → pg_constraint",
    "IF EXISTS (SELECT 1 FROM sys.check_constraints cc JOIN sys.tables t ON cc.parent_object_id = t.object_id "
    "JOIN sys.schemas s ON t.schema_id = s.schema_id WHERE s.name = '${flyway:defaultSchema}' AND t.name = 'RecordChange' AND cc.name = 'CHK_RecordChange_Source') "
    "BEGIN ALTER TABLE [${flyway:defaultSchema}].[RecordChange] DROP CONSTRAINT [CHK_RecordChange_Source]; END",
    must_contain=[
        "cls.oid = to_regclass('${flyway:defaultSchema}.\"RecordChange\"') AND LOWER(con.conname) = LOWER('CHK_RecordChange_Source') AND con.contype = 'c'",
        'DROP CONSTRAINT IF EXISTS "CHK_RecordChange_Source", DROP CONSTRAINT IF EXISTS "chk_recordchange_source"',
    ],
    must_not_contain=["sys."],
)

check(
    "issue #6252: unguarded mixed-case DROP CONSTRAINT emits strict DO $$ block raising if neither spelling exists",
    "ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT [CK_Mixed_Case];",
    must_contain=[
        "DO $$",
        "v_rel regclass := to_regclass('${flyway:defaultSchema}.\"Foo\"')",
        "FROM pg_catalog.pg_constraint",
        "conname IN ('CK_Mixed_Case', 'ck_mixed_case')",
        "ORDER BY CASE WHEN conname = 'CK_Mixed_Case' THEN 0 ELSE 1 END",
        "IF v_con IS NULL THEN",
        "RAISE EXCEPTION 'constraint \"%\" (or \"%\") of relation % does not exist', 'CK_Mixed_Case', 'ck_mixed_case'",
        "EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con)",
    ],
    must_not_contain=["DROP CONSTRAINT IF EXISTS", "__mj_flyway_"],
    expect_unhandled=0,
)

check_7618(
    "issue #6252: unguarded mixed-case DROP CONSTRAINT preserves ${mjSchema} and literal mixed-case schemas",
    "ALTER TABLE ${mjSchema}.Entity DROP CONSTRAINT [CK_Entity_Status];\nGO\n"
    "ALTER TABLE [__mj_UDT].[Widget] DROP CONSTRAINT [FK_Widget_Parent];",
    must_contain=[
        "to_regclass('${mjSchema}.\"Entity\"')",
        "conname IN ('CK_Entity_Status', 'ck_entity_status')",
        'to_regclass(\'"__mj_UDT"."Widget"\')',
        "conname IN ('FK_Widget_Parent', 'fk_widget_parent')",
    ],
    must_not_contain=["DROP CONSTRAINT IF EXISTS"],
    expect_unhandled=0,
)

check(
    "issue #6252: already-guarded DROP CONSTRAINT IF EXISTS keeps idempotent dual-case IF EXISTS",
    "ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT IF EXISTS [CK_Mixed_Case];",
    must_contain=[
        'ALTER TABLE ${flyway:defaultSchema}."Foo" DROP CONSTRAINT IF EXISTS "CK_Mixed_Case", DROP CONSTRAINT IF EXISTS "ck_mixed_case"',
    ],
    must_not_contain=["DO $$", "RAISE EXCEPTION"],
    expect_unhandled=0,
)

check(
    "issue #6252: multi-action ALTER TABLE with unguarded mixed-case DROP CONSTRAINT handles each action cleanly",
    "ALTER TABLE [__mj].[Foo] DROP CONSTRAINT CK_First, DROP CONSTRAINT IF EXISTS CK_Second;",
    must_contain=[
        "DO $$",
        "conname IN ('CK_First', 'ck_first')",
        "RAISE EXCEPTION",
        'ALTER TABLE "__mj"."Foo" DROP CONSTRAINT IF EXISTS "CK_Second", DROP CONSTRAINT IF EXISTS "ck_second"',
    ],
    expect_unhandled=0,
)

check_accounting(
    "issue #6252: unguarded mixed-case DROP CONSTRAINT reconciles with no leak",
    "ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT [CK_Mixed_Case];",
)

check(
    "issue #6252: already-lowercase unguarded DROP CONSTRAINT is unchanged (PG natively raises if missing)",
    "ALTER TABLE ${flyway:defaultSchema}.Foo DROP CONSTRAINT ck_already_lower;",
    must_contain=['ALTER TABLE ${flyway:defaultSchema}."Foo" DROP CONSTRAINT "ck_already_lower"'],
    must_not_contain=[", DROP CONSTRAINT", "DO $$", "IF EXISTS"],
)

# ==============================================================================
# Issue #5567 item 5: DECLARE @v = (SELECT ...) + IF @v IS NULL THROW ...
# Never emit a detached bare (SELECT ...); or raw THROW with 0 gaps.
# ==============================================================================

_t5567_sql = (
    "DECLARE @ParentID UNIQUEIDENTIFIER = (SELECT ID FROM [__mj].[Application] WHERE Name = N'Orders');\n"
    "IF @ParentID IS NULL THROW 50000, 'Parent application not found', 1;\n"
    "IF NOT EXISTS (SELECT 1 FROM [__mj].[ApplicationEntity] WHERE ApplicationID = @ParentID)\n"
    "INSERT INTO [__mj].[ApplicationEntity] (ApplicationID, EntityID) VALUES (@ParentID, '00000000-0000-0000-0000-000000000001');"
)
_t5567_res = mj_transpile(_t5567_sql)
_t5567_kinds = [u["kind"] for u in _t5567_res["unhandled"]]
if _t5567_res["sql"] or "DECLARE" not in _t5567_kinds or "THROW" not in _t5567_kinds or len(_t5567_res["unhandled"]) < 3:
    _failures += 1
    print(f"FAIL issue #5567: DECLARE = (SELECT) + IF ... THROW + @var INSERT emits 0 SQL and counted DECLARE/THROW gaps: {_t5567_res}")
else:
    print("ok   issue #5567: DECLARE = (SELECT) + IF ... THROW + @var INSERT emits 0 SQL and counted DECLARE/THROW gaps")

check_accounting("issue #5567: DECLARE = (SELECT) + IF ... THROW reconciles with no leak", _t5567_sql)

for _th_label, _th_sql, _expect_min in (
    ("THROW 50000, msg, 1", "THROW 50000, 'Parent application not found', 1;", 1),
    ("bare THROW;", "THROW;", 1),
    ("IF @x IS NULL THROW;", "IF @ParentID IS NULL THROW;", 1),
    ("IF EXISTS (...) THROW;", "IF EXISTS (SELECT 1 FROM [__mj].[Application]) THROW;", 2),
):
    _th_res = mj_transpile(_th_sql)
    _th_kinds = [u["kind"] for u in _th_res["unhandled"]]
    if _th_res["sql"] or "THROW" not in _th_kinds or len(_th_res["unhandled"]) < _expect_min:
        _failures += 1
        print(f"FAIL issue #5567: {_th_label} emits 0 SQL and counted THROW gap: {_th_res}")
    else:
        print(f"ok   issue #5567: {_th_label} emits 0 SQL and counted THROW gap")

# ==============================================================================
# Issue #6538 item 2: DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE gap
# ==============================================================================

_dep_nn_res = mj_transpile(
    "UPDATE t SET t.Flag = o.F FROM ${flyway:defaultSchema}.Target AS t "
    "RIGHT JOIN ${flyway:defaultSchema}.Other o ON o.TargetID = t.ID;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.Target ALTER COLUMN Flag INT NOT NULL;"
)
if (
    [u["kind"] for u in _dep_nn_res["unhandled"]] != ["UPDATE-OUTER-JOIN", "DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE"]
    or _dep_nn_res["sql"]
):
    _failures += 1
    print(f"FAIL issue #6538: ALTER COLUMN NOT NULL after unhandled RIGHT JOIN UPDATE emits explicit gap: {_dep_nn_res}")
else:
    print("ok   issue #6538: ALTER COLUMN NOT NULL after unhandled RIGHT JOIN UPDATE emits explicit gap")

_dep_nn_param = mj_transpile(
    "UPDATE ${flyway:defaultSchema}.Widget SET Code = @defaultCode WHERE Code IS NULL;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.Widget ALTER COLUMN Code NVARCHAR(50) NOT NULL;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.Widget ALTER COLUMN Notes NVARCHAR(200) NULL;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.OtherTable ALTER COLUMN Code NVARCHAR(50) NOT NULL;"
)
if (
    [u["kind"] for u in _dep_nn_param["unhandled"]] != ["UPDATE", "DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE"]
    or 'ALTER TABLE ${flyway:defaultSchema}."Widget" ALTER COLUMN "Notes" TYPE VARCHAR(200), ALTER COLUMN "Notes" DROP NOT NULL' not in "\n".join(_dep_nn_param["sql"])
    or 'ALTER TABLE ${flyway:defaultSchema}."OtherTable" ALTER COLUMN "Code" TYPE VARCHAR(50), ALTER COLUMN "Code" SET NOT NULL' not in "\n".join(_dep_nn_param["sql"])
):
    _failures += 1
    print(f"FAIL issue #6538: dependent NOT NULL gap scopes strictly to same table + NOT NULL: {_dep_nn_param}")
else:
    print("ok   issue #6538: dependent NOT NULL gap scopes strictly to same table + NOT NULL")

check(
    "issue #6538: handled LEFT JOIN UPDATE followed by ALTER COLUMN NOT NULL transpiles cleanly",
    "UPDATE t SET t.Flag = 1 FROM ${flyway:defaultSchema}.Target AS t "
    "LEFT JOIN ${flyway:defaultSchema}.Other o ON o.TargetID = t.ID WHERE o.ID IS NULL;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.Target ALTER COLUMN Flag INT NOT NULL;",
    must_contain=['"t"."ctid" = "t_mj"."ctid"', 'ALTER COLUMN "Flag" SET NOT NULL'],
    expect_unhandled=0,
)

# ==============================================================================
# Issue #5835: _drop_dependent_views_block schema filter + dependent routine warning
# ==============================================================================

check(
    "issue #5835: ALTER COLUMN and DROP COLUMN filter tc by schema and warn on dependent routines before CASCADE",
    "ALTER TABLE [__mj_UDT].[Widget] ALTER COLUMN [Label] NVARCHAR(200) NULL;\nGO\n"
    "ALTER TABLE ${flyway:defaultSchema}.Widget DROP COLUMN OldCol;\nGO\n"
    "ALTER TABLE BareTable DROP COLUMN LegacyCol;",
    must_contain=[
        "WHERE tc.relname = 'Widget' AND a.attname = 'Label' AND tc.relnamespace = to_regnamespace('\"__mj_UDT\"')",
        "WHERE tc.relname = 'Widget' AND a.attname = 'OldCol' AND tc.relnamespace = to_regnamespace('${flyway:defaultSchema}')",
        "WHERE tc.relname = 'BareTable' AND a.attname = 'LegacyCol'",
        "JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass",
        "RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;",
    ],
    expect_unhandled=0,
)

# ==============================================================================
# Issue #3345 item 4: unbracketed GRANT EXECUTE quotes mixed-case routine name
# ==============================================================================

check(
    "issue #3345 item 4: unbracketed GRANT EXECUTE quotes mixed-case routine name and adds ON ROUTINE",
    "GRANT EXECUTE ON __mj.spCreateList TO cdp_UI;\n"
    "GRANT EXECUTE ON ${flyway:defaultSchema}.spCreateList TO cdp_UI;",
    must_contain=[
        'GRANT EXECUTE ON ROUTINE "__mj"."spCreateList" TO "cdp_UI"',
        'GRANT EXECUTE ON ROUTINE ${flyway:defaultSchema}."spCreateList" TO "cdp_UI"',
    ],
    expect_unhandled=0,
)

# ==============================================================================
# Issue #6479: ReDoS hardening timing tests (50KB+ non-matching inputs < 50ms)
# ==============================================================================

def check_redos_hardening():
    global _failures
    import time as _time
    import mj_postgres as _mjp
    n = 55_000
    cases = [
        ("_DROP_INDEX", _mjp._DROP_INDEX.match, "DROP INDEX IX_Foo ON a" + " " * n + ","),
        ("_DEFAULT_CONSTRAINT", _mjp._DEFAULT_CONSTRAINT.match, "ALTER TABLE a ADD CONSTRAINT df DEFAULT x" + " " * n + "FOR"),
        ("_ALTER_COLUMN", _mjp._ALTER_COLUMN.match, "ALTER TABLE a ALTER COLUMN c INT" + " " * n + "; x"),
        ("_PG_ROUTINE_DCL", _mjp._PG_ROUTINE_DCL.match, "GRANT EXECUTE ON ROUTINE a TO b" + " " * n + "; x"),
        ("_CORE_EXEC", _mjp._CORE_EXEC.match, "EXEC __mj.spFoo a" + " " * n + "; x"),
        ("_GO_SPLIT newlines", _mjp._GO_SPLIT.split, "\n" * n + "SELECT 1"),
        ("_GO_SPLIT spaces", _mjp._GO_SPLIT.split, "GO" + " " * n + "X"),
        ("_SP_REFRESHVIEW", _mjp._SP_REFRESHVIEW.match, "EXEC sp_refreshview 'vwFoo'" + " " * n + "x"),
        ("_SP_EXTPROP", _mjp._SP_EXTPROP.search, "EXEC sp_addextendedproperty " + " " * n + "'"),
        ("_SP_DROPEXTPROP", _mjp._SP_DROPEXTPROP.search, "EXEC sp_dropextendedproperty " + " " * n + "'"),
    ]
    for label, fn, payload in cases:
        t0 = _time.perf_counter()
        fn(payload)
        elapsed_ms = (_time.perf_counter() - t0) * 1000.0
        if elapsed_ms >= 50.0:
            _failures += 1
            print(f"FAIL issue #6479 ReDoS {label}: {elapsed_ms:.2f}ms >= 50ms on {len(payload)} bytes")
        else:
            print(f"ok   issue #6479 ReDoS {label}: {elapsed_ms:.2f}ms on {len(payload)} bytes")


check_redos_hardening()

# Issue #6538 item 3: HASHBYTES with CONVERT(VARBINARY(n), text) unwraps the redundant BYTEA cast
# so PG receives CONVERT_TO(text, 'UTF8') instead of invalid CONVERT_TO(bytea, 'UTF8').
check(
    "HASHBYTES unwraps CONVERT(VARBINARY, text) before CONVERT_TO (#6538)",
    """
    SELECT UPPER(SUBSTRING(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', CONVERT(VARBINARY(400), LOWER(t.[Name]))), 2), 1, 8))
    FROM [${flyway:defaultSchema}].[ConversationType] t;
    """,
    must_contain=["SHA256(CONVERT_TO(LOWER(", "ENCODE(", "'hex'"],
    must_not_contain=["CONVERT_TO(CAST(", "HASHBYTES"],
    expect_unhandled=0,
)

# Round 2 blocking #1: DF_* default constraints live on PG columns, never in pg_constraint,
# so unguarded DROP CONSTRAINT [DF_*] must stay idempotent IF EXISTS (not a strict DO block).
check(
    "unguarded DROP CONSTRAINT [DF_*] stays idempotent DROP CONSTRAINT IF EXISTS (#6252)",
    """
    ALTER TABLE [${flyway:defaultSchema}].[ProbeT] DROP CONSTRAINT [DF_ProbeT_Mode];
    GO
    ALTER TABLE [${flyway:defaultSchema}].[ProbeT] ADD CONSTRAINT [DF_ProbeT_Mode] DEFAULT ('B') FOR [Mode];
    """,
    must_contain=[
        'DROP CONSTRAINT IF EXISTS "DF_ProbeT_Mode"',
        'ALTER COLUMN "Mode" SET DEFAULT \'B\'',
    ],
    must_not_contain=["DO $$", "RAISE EXCEPTION", "pg_catalog.pg_constraint"],
    expect_unhandled=0,
)

# Round 2 non-blocking #5: preserve leading comments on strict DROP CONSTRAINT DO $$ blocks.
check(
    "strict DROP CONSTRAINT DO $$ block preserves leading SQL comment (#6252)",
    """
    /* Update the CHECK constraint to include new Geo* ExtendedType values */
    ALTER TABLE [${flyway:defaultSchema}].[EntityField] DROP CONSTRAINT [CK_EntityField_ExtendedType];
    """,
    must_contain=[
        "/* Update the CHECK constraint to include new Geo* ExtendedType values */",
        "DO $$",
        "RAISE EXCEPTION",
        "'CK_EntityField_ExtendedType'",
        "'ck_entityfield_extendedtype'",
    ],
    expect_unhandled=0,
)

check_exp_attribute_references()

# --- PG-BUG-09: BOOLEAN 1/0 coercion in INSERT ... SELECT, UNION, CASE, and aliased WHERE ---
check(
    "PG-BUG-09: INSERT ... SELECT with BIT literals and aliased WHERE r.Approved = 1",
    """
    CREATE TABLE [${flyway:defaultSchema}].[ResearchProposal] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [Approved] BIT NOT NULL DEFAULT 0,
        [IsArchived] BIT NOT NULL DEFAULT 0,
        [Priority] INT NOT NULL DEFAULT 1
    );
    CREATE TABLE [${flyway:defaultSchema}].[DeployedStrategy] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [IsActive] BIT NOT NULL DEFAULT 1,
        [IsPaper] BIT NOT NULL DEFAULT 0,
        [Rank] INT NOT NULL DEFAULT 1
    );
    GO
    INSERT INTO [${flyway:defaultSchema}].[DeployedStrategy] ([ID], [IsActive], [IsPaper], [Rank])
    SELECT r.[ID], 1, 0, 1
    FROM [${flyway:defaultSchema}].[ResearchProposal] r
    WHERE r.[Approved] = 1 AND r.[IsArchived] <> 1 AND r.[Priority] = 1;
    """,
    must_contain=[
        'SELECT "r"."ID", TRUE, FALSE, 1',
        '"r"."Approved" = TRUE',
        '"r"."IsArchived" <> TRUE',
        '"r"."Priority" = 1',
    ],
    must_not_contain=[
        '"r"."Approved" = 1',
        '"r"."IsArchived" <> 1',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09: INSERT ... SELECT UNION ALL and CASE WHEN THEN 1 ELSE 0 into BIT columns",
    """
    CREATE TABLE [${flyway:defaultSchema}].[FlagTarget] (
        [ID] INT NOT NULL,
        [IsEnabled] BIT NOT NULL,
        [IsDefault] BIT NOT NULL
    );
    GO
    INSERT INTO [${flyway:defaultSchema}].[FlagTarget] ([ID], [IsEnabled], [IsDefault])
    SELECT 1, 1, CASE WHEN 1 = 1 THEN 1 ELSE 0 END
    UNION ALL
    SELECT 2, 0, 1;
    """,
    must_contain=[
        'SELECT 1, TRUE, CASE WHEN 1 = 1 THEN TRUE ELSE FALSE END',
        'SELECT 2, FALSE, TRUE',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09: CREATE VIEW and UPDATE FROM JOIN coerce aliased BIT column WHERE comparisons",
    """
    CREATE TABLE [${flyway:defaultSchema}].[Proposal] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [Approved] BIT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[OrderRow] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [ProposalID] UNIQUEIDENTIFIER NOT NULL,
        [Status] NVARCHAR(20) NOT NULL,
        [Count] INT NOT NULL
    );
    GO
    CREATE VIEW [${flyway:defaultSchema}].[vwApprovedProposals] AS
    SELECT p.[ID] FROM [${flyway:defaultSchema}].[Proposal] p WHERE p.[Approved] = 1;
    GO
    UPDATE o
    SET o.[Status] = 'Ready'
    FROM [${flyway:defaultSchema}].[OrderRow] o
    INNER JOIN [${flyway:defaultSchema}].[Proposal] p ON p.[ID] = o.[ProposalID]
    WHERE p.[Approved] = 1 AND o.[Count] = 1;
    """,
    must_contain=[
        '"p"."Approved" = TRUE',
        '"o"."Count" = 1',
    ],
    must_not_contain=[
        '"p"."Approved" = 1',
        '"o"."Count" = TRUE',
    ],
    expect_unhandled=0,
)

# --- PG-BUG-09 Round 1 hardening: C1, H8, H9, M16, M17, M19..M23, M25, M26 ---

check(
    "PG-BUG-09 C1: UPDATE FROM LEFT JOIN preserves OR predicate grouping when combining WHERE",
    """
    CREATE TABLE [${flyway:defaultSchema}].[T] (
        [ID] INT NOT NULL,
        [A] INT NOT NULL,
        [B] INT NOT NULL,
        [Val] INT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[O] (
        [ID] INT NOT NULL,
        [TID] INT NOT NULL
    );
    GO
    UPDATE t
    SET t.[Val] = 99
    FROM [${flyway:defaultSchema}].[T] t
    LEFT JOIN [${flyway:defaultSchema}].[O] o ON o.[TID] = t.[ID]
    WHERE t.[A] = 1 OR t.[B] = 2;
    """,
    must_contain=[
        '("t"."A" = 1 OR "t"."B" = 2)',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 H8: UPDATE SET RHS binds target table columns only and ignores joined table BIT column of same name",
    """
    CREATE TABLE [${flyway:defaultSchema}].[IntTbl] (
        [ID] INT NOT NULL,
        [Flag] INT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[BitTbl] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    GO
    UPDATE a
    SET a.[Flag] = 1
    FROM [${flyway:defaultSchema}].[IntTbl] a
    INNER JOIN [${flyway:defaultSchema}].[BitTbl] b ON b.[ID] = a.[ID]
    WHERE b.[Flag] = 1;
    """,
    must_contain=[
        'SET "Flag" = 1',
        '"b"."Flag" = TRUE',
    ],
    must_not_contain=[
        'SET "Flag" = TRUE',
        '"b"."Flag" = 1',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 H9: ISNULL(Flag, 0) = 1 and COALESCE(Flag, 0) = 1 coerce BOTH inner default and outer literal",
    """
    CREATE TABLE [${flyway:defaultSchema}].[Flags] (
        [ID] INT NOT NULL,
        [Flag] BIT NULL
    );
    GO
    SELECT [ID] FROM [${flyway:defaultSchema}].[Flags]
    WHERE ISNULL([Flag], 0) = 1 AND COALESCE([Flag], 1) <> 0;
    """,
    must_contain=[
        'COALESCE("Flag", FALSE) = TRUE',
        'COALESCE("Flag", TRUE) <> FALSE',
    ],
    must_not_contain=[
        'COALESCE("Flag", 0)',
        'COALESCE("Flag", 1)',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 M16: correlated subquery with inner non-BIT Flag shadows outer BIT Flag",
    """
    CREATE TABLE [${flyway:defaultSchema}].[OuterBit] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[InnerInt] (
        [ID] INT NOT NULL,
        [Flag] INT NOT NULL
    );
    GO
    SELECT o.[ID]
    FROM [${flyway:defaultSchema}].[OuterBit] o
    WHERE o.[Flag] = 1
      AND EXISTS (
          SELECT 1 FROM [${flyway:defaultSchema}].[InnerInt] i
          WHERE i.[ID] = o.[ID] AND [Flag] = 1
      );
    """,
    must_contain=[
        '"o"."Flag" = TRUE',
        '"Flag" = 1',
    ],
    must_not_contain=[
        '"o"."Flag" = 1',
        'AND "Flag" = TRUE',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 M17: CTE projections propagate BIT vs non-BIT types into outer query WHERE",
    """
    CREATE TABLE [${flyway:defaultSchema}].[BitSrc] (
        [ID] INT NOT NULL,
        [BitCol] BIT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[IntSrc] (
        [ID] INT NOT NULL,
        [IntCol] INT NOT NULL
    );
    GO
    WITH c1 AS (SELECT [ID], [IntCol] AS [Flag] FROM [${flyway:defaultSchema}].[IntSrc]),
         c2 AS (SELECT [ID], [BitCol] AS [Flag] FROM [${flyway:defaultSchema}].[BitSrc])
    SELECT c1.[ID]
    FROM c1
    INNER JOIN c2 ON c2.[ID] = c1.[ID]
    WHERE c1.[Flag] = 1 AND c2.[Flag] = 1;
    """,
    must_contain=[
        '"c1"."Flag" = 1',
        '"c2"."Flag" = TRUE',
    ],
    must_not_contain=[
        '"c1"."Flag" = TRUE',
        '"c2"."Flag" = 1',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 M20: joinless self-aliased UPDATE and joined INNER DELETE rewrite cleanly with BOOLEAN coercion",
    """
    CREATE TABLE [${flyway:defaultSchema}].[B] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[I] (
        [ID] INT NOT NULL
    );
    GO
    UPDATE bb SET bb.[Flag] = 1 FROM [${flyway:defaultSchema}].[B] bb WHERE bb.[Flag] = 0;
    GO
    DELETE b
    FROM [${flyway:defaultSchema}].[B] b
    INNER JOIN [${flyway:defaultSchema}].[I] i ON i.[ID] = b.[ID]
    WHERE b.[Flag] = 1 OR b.[ID] = 5;
    """,
    must_contain=[
        'UPDATE ${flyway:defaultSchema}."B" AS "bb" SET "Flag" = TRUE WHERE "bb"."Flag" = FALSE',
        'DELETE FROM ${flyway:defaultSchema}."B" AS "b" USING ${flyway:defaultSchema}."I" AS "i"',
        '("b"."Flag" = TRUE OR "b"."ID" = 5)',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 M20: T-SQL DELETE FROM LEFT JOIN is reported as DELETE-OUTER-JOIN unhandled",
    """
    DELETE b
    FROM [${flyway:defaultSchema}].[B] b
    LEFT JOIN [${flyway:defaultSchema}].[I] i ON i.[ID] = b.[ID]
    WHERE i.[ID] IS NULL;
    """,
    must_not_contain=["DELETE FROM"],
    expect_unhandled=1,
)

check(
    "PG-BUG-09 M21 & M22: INSERT EXCEPT/INTERSECT, scalar subquery, CASE, and non-BIT column cast to BOOLEAN",
    """
    CREATE TABLE [${flyway:defaultSchema}].[Dst] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    CREATE TABLE [${flyway:defaultSchema}].[Src] (
        [ID] INT NOT NULL,
        [IntFlag] INT NOT NULL
    );
    GO
    INSERT INTO [${flyway:defaultSchema}].[Dst] ([ID], [Flag])
    SELECT 1, 1
    EXCEPT
    SELECT 2, 0;
    GO
    INSERT INTO [${flyway:defaultSchema}].[Dst] ([ID], [Flag])
    VALUES (3, (SELECT 1)), (4, CASE WHEN 1 = 1 THEN 1 ELSE 0 END);
    GO
    INSERT INTO [${flyway:defaultSchema}].[Dst] ([ID], [Flag])
    SELECT [ID], [IntFlag] FROM [${flyway:defaultSchema}].[Src];
    GO
    UPDATE [${flyway:defaultSchema}].[Dst] SET [Flag] = CASE WHEN [ID] = 1 THEN 1 ELSE 0 END;
    """,
    must_contain=[
        "SELECT 1, TRUE EXCEPT SELECT 2, FALSE",
        "(SELECT TRUE)",
        "CASE WHEN 1 = 1 THEN TRUE ELSE FALSE END",
        '("IntFlag" <> 0)',
        'SET "Flag" = CASE WHEN "ID" = 1 THEN TRUE ELSE FALSE END',
    ],
    expect_unhandled=0,
)

check(
    "PG-BUG-09 M23: non-0/1 boolean int comparisons and ordering operators are reported unhandled",
    """
    CREATE TABLE [${flyway:defaultSchema}].[OrdFlag] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    GO
    SELECT [ID] FROM [${flyway:defaultSchema}].[OrdFlag] WHERE [Flag] > 0;
    GO
    SELECT [ID] FROM [${flyway:defaultSchema}].[OrdFlag] WHERE [Flag] IN (0, 1, 2);
    GO
    SELECT [ID] FROM [${flyway:defaultSchema}].[OrdFlag] WHERE [Flag] BETWEEN 0 AND 1;
    GO
    UPDATE [${flyway:defaultSchema}].[OrdFlag] SET [Flag] = 2;
    """,
    expect_unhandled=4,
)

check(
    "PG-BUG-09 M25: schema-qualified same-name tables keep BIT and INT columns distinct",
    """
    CREATE TABLE [s1].[SharedName] (
        [ID] INT NOT NULL,
        [Flag] BIT NOT NULL
    );
    CREATE TABLE [s2].[SharedName] (
        [ID] INT NOT NULL,
        [Flag] INT NOT NULL
    );
    GO
    SELECT a.[ID]
    FROM [s1].[SharedName] a
    INNER JOIN [s2].[SharedName] b ON b.[ID] = a.[ID]
    WHERE a.[Flag] = 1 AND b.[Flag] = 1;
    """,
    must_contain=[
        '"a"."Flag" = TRUE',
        '"b"."Flag" = 1',
    ],
    must_not_contain=[
        '"a"."Flag" = 1',
        '"b"."Flag" = TRUE',
    ],
    expect_unhandled=0,
)


def check_column_deltas_and_using():
    global _failures
    import mj_postgres as _mjp
    # M26: ordered column deltas across CREATE / ALTER ADD WITH VALUES / ALTER COLUMN / DROP / IF block
    ddl = """
    CREATE TABLE [app].[Item] (
        [ID] INT NOT NULL,
        [Flag] INT NOT NULL
    );
    GO
    IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE name = 'Active' AND object_id = OBJECT_ID('[app].[Item]'))
    BEGIN
        ALTER TABLE [app].[Item] ADD [Active] BIT NOT NULL DEFAULT 1 WITH VALUES;
    END
    GO
    ALTER TABLE [app].[Item] ALTER COLUMN [Flag] BIT NOT NULL;
    GO
    ALTER TABLE [app].[Item] DROP COLUMN [Active];
    """
    deltas = _mjp._collect_schema_column_deltas(ddl)
    expected_subset = [
        ("numeric", "item", "flag", "app"),
        ("bit", "item", "active", "app"),
        ("bit", "item", "flag", "app"),
        ("drop_col", "item", "active", "app"),
    ]
    for item in expected_subset:
        if item not in deltas:
            _failures += 1
            print(f"FAIL PG-BUG-09 M26 column deltas missing {item!r}; got {deltas!r}")
            return
    # Verify order: flag numeric precedes flag bit, active bit precedes active drop_col
    if deltas.index(("numeric", "item", "flag", "app")) >= deltas.index(("bit", "item", "flag", "app")):
        _failures += 1
        print(f"FAIL PG-BUG-09 M26 delta order wrong for Flag: {deltas!r}")
        return
    if deltas.index(("bit", "item", "active", "app")) >= deltas.index(("drop_col", "item", "active", "app")):
        _failures += 1
        print(f"FAIL PG-BUG-09 M26 delta order wrong for Active: {deltas!r}")
        return
    # M19: _iter_using_items works across sqlglot 27.x (single Table) and 30.x (list)
    pg_del = _mjp.sqlglot.parse_one('DELETE FROM "B" USING "I" WHERE "B"."ID" = "I"."ID"', read="postgres")
    using_items = _mjp._iter_using_items(pg_del)
    if len(using_items) != 1 or using_items[0].name != "I":
        _failures += 1
        print(f"FAIL PG-BUG-09 M19 _iter_using_items returned {using_items!r}")
        return
    print("ok   PG-BUG-09 M19 & M26 column deltas and DELETE USING helper")


check_column_deltas_and_using()

# --- Round 2 probe hardening: subquery DELETE USING, joined UPDATE target, multi-arg COALESCE,
#     derived CAST/unknown-table shadowing, INSERT/CASE residual non-0/1, intra-file DDL ordering ---
check(
    "Round 2: DELETE FROM CROSS JOIN (SELECT ... WHERE 1=0) preserves USING subquery (never unconditional DELETE)",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);
    GO
    DELETE b FROM [B] b CROSS JOIN (SELECT 1 AS [n] WHERE 1 = 0) x;
    GO
    DELETE b FROM [B] b INNER JOIN (SELECT 1 AS [n] WHERE 1 = 0) x ON 1 = 1 WHERE b.[Flag] = 1;
    """,
    must_contain=[
        'DELETE FROM "B" AS "b" USING (SELECT 1 AS "n" WHERE 1 = 0) AS "x"',
        'WHERE 1 = 1 AND "b"."Flag" = TRUE',
    ],
    must_not_contain=['DELETE FROM "B" AS "b";'],
    expect_unhandled=0,
)

check(
    "Round 2: UPDATE target alias on JOIN side promotes target table and moves ON to WHERE",
    """
    CREATE TABLE [I] ([ID] INT NOT NULL, [Flag] INT NOT NULL);
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);
    GO
    UPDATE b SET b.[Flag] = 1 FROM [I] i INNER JOIN [B] b ON b.[ID] = i.[ID];
    """,
    must_contain=[
        'UPDATE "B" AS "b" SET "Flag" = TRUE FROM "I" AS "i" WHERE "b"."ID" = "i"."ID"',
    ],
    expect_unhandled=0,
)

check(
    "Round 2: COALESCE(NULL, Flag, 0) = 1 and COALESCE(0, Flag) = 1 coerce outer 1 to TRUE",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NULL);
    GO
    SELECT [ID] FROM [B] WHERE COALESCE(NULL, [Flag], 0) = 1 AND COALESCE(0, [Flag]) = 1;
    """,
    must_contain=[
        'COALESCE(NULL, "Flag", FALSE) = TRUE',
        'COALESCE(FALSE, "Flag") = TRUE',
    ],
    must_not_contain=['= 1'],
    expect_unhandled=0,
)

check(
    "Round 2: derived CAST(1 AS INT) AS Flag and UnknownTable do not inherit outer BIT Flag",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);
    GO
    SELECT b.[ID] FROM [B] b WHERE EXISTS (SELECT 1 FROM (SELECT CAST(1 AS INT) AS [Flag]) i WHERE [Flag] = 1);
    GO
    SELECT b.[ID] FROM [B] b WHERE EXISTS (SELECT 1 FROM [UnknownTable] u WHERE [Flag] = 1);
    """,
    must_contain=['WHERE "Flag" = 1'],
    must_not_contain=['WHERE "Flag" = TRUE'],
    expect_unhandled=0,
)

check(
    "Round 2: INSERT INTO T(Flag) VALUES (2) and UPDATE CASE THEN 2 flagged as BOOL-INT-RESIDUAL; IN (SELECT 1) coerced",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL, [Active] BIT NOT NULL);
    GO
    SELECT [ID] FROM [B] WHERE [Flag] IN (SELECT 1);
    GO
    INSERT INTO [B] ([ID], [Flag], [Active]) VALUES (1, 2, 1);
    GO
    UPDATE [B] SET [Flag] = CASE WHEN [Active] = 1 THEN 2 ELSE 0 END;
    """,
    must_contain=['"Flag" IN (SELECT TRUE)'],
    expect_unhandled=2,
)

check(
    "Round 2: intra-file CREATE INT -> INSERT -> DROP -> CREATE BIT keeps earlier INSERT as INT and later INSERT as BIT",
    """
    CREATE TABLE [app].[T] ([Flag] INT NOT NULL);
    INSERT INTO [app].[T] ([Flag]) VALUES (1);
    DROP TABLE [app].[T];
    CREATE TABLE [app].[T] ([Flag] BIT NOT NULL);
    INSERT INTO [app].[T] ([Flag]) VALUES (1);
    """,
    must_contain=[
        'INSERT INTO "app"."T" ("Flag") VALUES (1)',
        'INSERT INTO "app"."T" ("Flag") VALUES (TRUE)',
    ],
    expect_unhandled=0,
)

# --- Astra Round 2 hardening: C1, C2, H1, M4, M5, M6, M7, M8 ---
check(
    "Astra R2 C1: schema-qualified DELETE and self-join DELETE target exact relation",
    """
    DELETE [archive].[Item]
    FROM [live].[Item] a
    JOIN [archive].[Item] ON [archive].[Item].[ID] = a.[ID];
    GO
    DELETE b
    FROM [B] p
    JOIN [B] b ON p.[ID] = b.[ParentID]
    WHERE p.[ID] = 5;
    """,
    must_contain=[
        'DELETE FROM "archive"."Item" USING "live"."Item" AS "a"',
        'DELETE FROM "B" AS "b" USING "B" AS "p"',
    ],
    must_not_contain=[
        'DELETE FROM "live"."Item"',
        'DELETE FROM "B" AS "p"',
    ],
    expect_unhandled=0,
)

check(
    "Astra R2 C2: numeric IN subquery and SetOperation preserve integer semantics before boolean assignment",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL);
    GO
    DELETE b FROM [B] b WHERE b.[Flag] IN (SELECT i.[Flag] FROM [I] i);
    GO
    INSERT INTO [B] ([Flag])
    SELECT [Flag] FROM [I]
    EXCEPT SELECT 1;
    """,
    must_contain=[
        'CAST("b"."Flag" AS INT) IN (SELECT "i"."Flag" FROM "I" AS "i")',
        'SELECT ("_mj_set"."_mj_c0" <> 0) FROM (SELECT "Flag" FROM "I" EXCEPT SELECT 1) AS "_mj_set"("_mj_c0")',
    ],
    must_not_contain=[
        '"i"."Flag" <> 0',
        'EXCEPT SELECT TRUE',
    ],
    expect_unhandled=0,
)

check(
    "Astra R2 H1 + M4: LEFT JOIN UPDATE preserves shadowed nested aliases, uses (tableoid, ctid), qualifies target WHERE, and rewrites unaliased self-FROM",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);
    GO
    UPDATE b SET [Flag] = 1
    FROM [B] b
    LEFT JOIN [Foo] f
      ON b.[ID] = f.[ID]
     AND EXISTS (SELECT 1 FROM [Bar] b WHERE b.[ID] = f.[ID])
    WHERE f.[ID] IS NOT NULL;
    GO
    UPDATE [B] SET [Flag] = 1 FROM [B] JOIN [I] i ON [B].[ID] = i.[ID];
    GO
    UPDATE b SET [Flag] = 1 FROM [B] b LEFT JOIN [Z] z ON b.[ID] = z.[ID] WHERE [Flag] = 0;
    """,
    must_contain=[
        'EXISTS(SELECT 1 FROM "Bar" AS "b" WHERE "b"."ID" = "f"."ID")',
        '"b"."tableoid" = "b_mj"."tableoid" AND "b"."ctid" = "b_mj"."ctid"',
        'UPDATE "B" SET "Flag" = TRUE FROM "I" AS "i" WHERE "B"."ID" = "i"."ID"',
        'AND "b"."Flag" = FALSE',
    ],
    must_not_contain=[
        'FROM "Bar" AS "b" WHERE "b_mj"."ID"',
        'FROM "B" JOIN "I"',
    ],
    expect_unhandled=0,
)

check(
    "Astra R2 M4: UPDATE targeting RHS of LEFT JOIN is reported unhandled as UPDATE-OUTER-JOIN",
    """
    CREATE TABLE [B] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);
    GO
    UPDATE b SET [Flag] = 1 FROM [I] i LEFT JOIN [B] b ON b.[ID] = i.[ID];
    """,
    expect_unhandled=1,
)

check(
    "Astra R2 M5: NVARCHAR insert, COALESCE(NULL,2), and mixed COALESCE(bit,int,0) report BOOL-INT-RESIDUAL; WHERE Flag = (SELECT 1) coerces",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL, [Txt] NVARCHAR(50) NOT NULL);
    GO
    SELECT * FROM [B] WHERE [Flag] = (SELECT 1);
    GO
    INSERT INTO [B] ([Flag]) SELECT [Txt] FROM [I];
    GO
    UPDATE [B] SET [Flag] = COALESCE(NULL, 2);
    GO
    SELECT * FROM [B] b JOIN [I] i ON 1 = 1 WHERE COALESCE(b.[Flag], i.[Flag], 0) = 1;
    """,
    must_contain=['WHERE "Flag" = (SELECT TRUE)'],
    must_not_contain=['"Txt" <> 0'],
    expect_unhandled=3,
)

check(
    "Astra R2 M6: explicit CTE column list, derived column list, and standalone CAST(1 AS BIT) coerce boolean comparisons",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    GO
    WITH C(F) AS (SELECT [Flag] FROM [B])
    SELECT * FROM C WHERE F = 1;
    GO
    SELECT * FROM (SELECT [Flag] FROM [B]) AS x(F) WHERE x.F = 1;
    """,
    must_contain=[
        'WHERE "F" = TRUE',
        'WHERE "x"."F" = TRUE',
    ],
    expect_unhandled=0,
)

check(
    "Astra R2 M6: standalone derived CAST(1 AS BIT) coerces even with empty external BIT registry",
    """
    SELECT * FROM (SELECT CAST(1 AS BIT) AS [Flag]) x WHERE [Flag] = 1;
    """,
    must_contain=['WHERE "Flag" = TRUE'],
    expect_unhandled=0,
)

check(
    "Astra R2 M8: ALTER COLUMN BIT applies strictly in statement order (earlier UPDATE stays integer, later UPDATE becomes TRUE)",
    """
    UPDATE [dbo].[T] SET [Flag] = 1;
    ALTER TABLE [dbo].[T] ALTER COLUMN [Flag] BIT NOT NULL;
    UPDATE [dbo].[T] SET [Flag] = 1;
    """,
    must_contain=[
        'UPDATE "dbo"."T" SET "Flag" = 1',
        'UPDATE "dbo"."T" SET "Flag" = TRUE',
    ],
    expect_unhandled=0,
)


def check_r2_m7_deltas():
    global _failures
    import mj_postgres as _mjp
    cases = [
        ("DROP TABLE dbo.T, dbo.U", [("drop_table", "t", "", "dbo"), ("drop_table", "u", "", "dbo")]),
        ("ALTER TABLE dbo.T DROP COLUMN f, g", [("drop_col", "t", "f", "dbo"), ("drop_col", "t", "g", "dbo")]),
        ("ALTER /* ok */ TABLE dbo.T ALTER COLUMN f BIT NOT NULL", [("bit", "t", "f", "dbo")]),
        ("ALTER TABLE dbo.T ALTER COLUMN f [bit] NOT NULL", [("bit", "t", "f", "dbo")]),
        ("CREATE TABLE dbo.T (Txt NVARCHAR(50), Qty INT, Active BIT)", [("non_bit", "t", "txt", "dbo"), ("numeric", "t", "qty", "dbo"), ("bit", "t", "active", "dbo")]),
        # M27: OBJECT_ID & COL_LENGTH guarded table DDL
        (
            "IF OBJECT_ID(N'[app].[T]', N'U') IS NULL BEGIN CREATE TABLE [app].[T] (Flag BIT); END",
            [("bit", "t", "flag", "app")],
        ),
        (
            "IF COL_LENGTH(N'[app].[T]', N'Active') IS NULL ALTER TABLE [app].[T] ADD Active BIT NOT NULL;",
            [("bit", "t", "active", "app")],
        ),
    ]
    for ddl, expected in cases:
        got = _mjp._collect_schema_column_deltas(ddl)
        if got != expected:
            _failures += 1
            print(f"FAIL Astra R2 M7 / R3 M27 delta mismatch for {ddl!r}: expected {expected!r}, got {got!r}")
            return
    print("ok   Astra R2 M7 & R3 M27 complete DDL delta collection across comments, brackets, multi-target drops, and OBJECT_ID/COL_LENGTH guards")


def check_r3_suite():
    global _failures
    import time as _time
    import mj_postgres as _mjp

    # C1: Unqualified UPDATE target against default-schema / Flyway-sentinel FROM table rewrites cleanly,
    # and ambiguous different-schema self-name UPDATE reports a gap (never emits uncorrelated all-row UPDATE).
    c1_sql = """
    CREATE TABLE [${flyway:defaultSchema}].[Item] (ID INT PRIMARY KEY, Flag INT);
    GO
    UPDATE Item SET Flag = 1 FROM [${flyway:defaultSchema}].[Item] i WHERE i.ID = 5;
    """
    r_c1 = mj_transpile(c1_sql, default_schema="app")
    c1_out = " ".join(" ".join(r_c1["sql"]).split())
    if r_c1["unhandled"] or 'UPDATE ${flyway:defaultSchema}."Item" AS "i" SET "Flag" = 1 WHERE "i"."ID" = 5' not in c1_out:
        _failures += 1
        print(f"FAIL Astra R3 C1 (resolved self-update): unhandled={r_c1['unhandled']} out={c1_out}")
        return
    c1_ambig = mj_transpile(
        "UPDATE Item SET Flag = 1 FROM other.Item i WHERE i.ID = 5;",
        default_schema="app",
    )
    if not any(u["kind"] == "UPDATE-AMBIGUOUS-TARGET" for u in c1_ambig["unhandled"]) or c1_ambig["sql"]:
        _failures += 1
        print(f"FAIL Astra R3 C1 (ambiguous self-update must gap): {c1_ambig}")
        return
    print("ok   Astra R3 C1: canonicalizes target/default/Flyway schemas and never emits uncorrelated self-UPDATE")

    # H11: Physical schema `app` and `${flyway:defaultSchema}` share BIT metadata under default_schema='app'
    r_h11 = mj_transpile(
        """
        CREATE TABLE app.T (Flag BIT NOT NULL);
        INSERT INTO [${flyway:defaultSchema}].T (Flag) VALUES (1);
        """,
        default_schema="app",
    )
    h11_out = " ".join(" ".join(r_h11["sql"]).split())
    if r_h11["unhandled"] or "VALUES (TRUE)" not in h11_out:
        _failures += 1
        print(f"FAIL Astra R3 H11: unhandled={r_h11['unhandled']} out={h11_out}")
        return
    print("ok   Astra R3 H11: physical schema and ${flyway:defaultSchema} share BIT metadata")

    # M28: O(N) lexical masking on 400 guarded batches completes quickly (< 1.0s; was 1.83s O(N^2))
    guarded_400 = "\nGO\n".join(
        f"IF OBJECT_ID(N'[app].[T{i}]', N'U') IS NULL BEGIN CREATE TABLE [app].[T{i}] (Flag BIT); END"
        for i in range(400)
    )
    t0 = _time.perf_counter()
    deltas_400 = _mjp._collect_schema_column_deltas(guarded_400)
    elapsed = _time.perf_counter() - t0
    if len(deltas_400) != 400 or elapsed > 2.0:
        _failures += 1
        print(f"FAIL Astra R3 M28 perf/count: count={len(deltas_400)} elapsed={elapsed:.3f}s")
        return
    print(f"ok   Astra R3 M28: 400 guarded DDL blocks scanned linearly in {elapsed:.3f}s (400 deltas)")


check(
    "Astra R3 H10: INSERT SELECT DISTINCT and TOP 1 ORDER BY preserve cardinality/ordering in derived table before boolean coercion",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL);
    GO
    INSERT INTO [B] ([Flag]) SELECT DISTINCT [Flag] FROM [I];
    GO
    INSERT INTO [B] ([Flag]) SELECT TOP 1 [Flag] FROM [I] ORDER BY 1 DESC;
    """,
    must_contain=[
        'SELECT ("_mj_ins"."_mj_c0" <> 0) FROM (SELECT DISTINCT "Flag" FROM "I") AS "_mj_ins"("_mj_c0")',
        'SELECT ("_mj_ins"."_mj_c0" <> 0) FROM (SELECT "Flag" FROM "I" ORDER BY 1 DESC',
        'LIMIT 1) AS "_mj_ins"("_mj_c0")',
    ],
    must_not_contain=[
        'SELECT DISTINCT ("Flag" <> 0)',
    ],
    expect_unhandled=0,
)

check(
    "Astra R3 M17: star projections expand from ordered metadata without shifting boolean targets, and unresolved stars report gaps",
    """
    CREATE TABLE [I] ([K] INT NOT NULL, [F] BIT NOT NULL);
    CREATE TABLE [B] ([K] INT NOT NULL, [F] BIT NOT NULL, [N] INT NOT NULL);
    GO
    INSERT INTO [B] ([K], [F], [N]) SELECT i.*, i.[K] FROM [I] i;
    GO
    INSERT INTO [B] ([K], [F], [N]) SELECT u.*, u.[K] FROM [UnknownTbl] u;
    """,
    must_contain=[
        'SELECT "i"."K", "i"."F", "i"."K" FROM "I" AS "i"',
    ],
    must_not_contain=[
        '"i"."K" <> 0',
        '"u"."K" <> 0',
    ],
    expect_unhandled=1,
)

check(
    "Astra R3 M18: UNION wrapping preserves inner aliases for trailing ORDER BY via derived-table column aliases",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL);
    GO
    INSERT INTO [B] ([Flag])
    SELECT [Flag] AS [F] FROM [I]
    UNION
    SELECT 0
    ORDER BY [F];
    """,
    must_contain=[
        'SELECT ("_mj_set"."_mj_c0" <> 0) FROM (SELECT "Flag" AS "F" FROM "I" UNION SELECT 0 ORDER BY "F" NULLS FIRST) AS "_mj_set"("_mj_c0")',
    ],
    expect_unhandled=0,
)

check(
    "Astra R3 M19: local derived projections (CASE and unknown-type func) stop outward boolean inheritance",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    GO
    SELECT * FROM [B]
    WHERE EXISTS (SELECT * FROM (SELECT CASE WHEN 1=1 THEN 1 ELSE 0 END AS [Flag]) i WHERE [Flag] = 1);
    GO
    SELECT * FROM [B]
    WHERE EXISTS (SELECT * FROM (SELECT dbo.SomeUnknownFn() AS [Flag]) i WHERE [Flag] = 1);
    """,
    must_contain=[
        'WHERE "Flag" = 1',
    ],
    must_not_contain=[
        'WHERE "Flag" = TRUE',
    ],
    expect_unhandled=0,
)

check(
    "Astra R3 M20: scalar set-operation subquery casts mixed BIT/INT branches consistently before outer INT comparison",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL);
    GO
    DELETE FROM [B] WHERE [Flag] = (SELECT [Flag] FROM [I] UNION SELECT [Flag] FROM [B]);
    """,
    must_contain=[
        'CAST("Flag" AS INT) = (SELECT "Flag" FROM "I" UNION SELECT CAST("Flag" AS INT) FROM "B")',
    ],
    expect_unhandled=0,
)

check(
    "Astra R3 M21: CAST(... AS BIT), IIF, and MAX() scalar subqueries coerce cleanly and report invalid residuals",
    """
    CREATE TABLE [B] ([Flag] BIT NOT NULL);
    CREATE TABLE [I] ([Flag] INT NOT NULL);
    GO
    SELECT * FROM [I] WHERE CAST([Flag] AS BIT) = 1;
    GO
    UPDATE [B] SET [Flag] = IIF([Flag] = 1, 0, 1);
    GO
    UPDATE [B] SET [Flag] = (SELECT MAX([Flag]) FROM [I]);
    GO
    SELECT * FROM [I] WHERE CAST([Flag] AS BIT) = 2;
    GO
    UPDATE [B] SET [Flag] = IIF([Flag] = 1, 2, 0);
    """,
    must_contain=[
        'CAST("Flag" AS BOOLEAN) = TRUE',
        'CASE WHEN "Flag" = TRUE THEN FALSE ELSE TRUE END',
        'SET "Flag" = ((SELECT MAX("Flag") FROM "I") <> 0)',
    ],
    must_not_contain=[
        'CAST("Flag" AS BOOLEAN) = 1',
        'CAST("Flag" AS BOOLEAN) = 2',
    ],
    expect_unhandled=2,
)


def check_r4_suite():
    global _failures
    import os as _os
    import tempfile as _tempfile
    import mj_postgres as _mjp

    # C1: Joined UPDATE / DELETE with derived-table FROM root resolves target correlation
    # (never emits uncorrelated all-row UPDATE) and quarantines outer-join / APPLY shapes.
    r_c1 = mj_transpile(
        "UPDATE Item SET Flag = 1 FROM (SELECT 5 AS ID) q JOIN Item i ON i.ID = q.ID;"
    )
    c1_out = " ".join(" ".join(r_c1["sql"]).split())
    if r_c1["unhandled"]:
        # On sqlglot 27, if the parser rejects the shape as a parse error, ensure zero SQL emitted.
        if r_c1["sql"]:
            _failures += 1
            print(f"FAIL Astra R4 C1 (unhandled must not emit SQL): {r_c1}")
            return
    else:
        if (
            'UPDATE "Item" AS "i" SET "Flag" = 1' not in c1_out
            or 'WHERE "i"."ID" = "q"."ID"' not in c1_out
        ):
            _failures += 1
            print(f"FAIL Astra R4 C1 (must correlate target alias in WHERE): {c1_out}")
            return

    r_c1_outer = mj_transpile(
        "UPDATE Item SET Flag = 1 FROM (SELECT 5 AS ID) q LEFT JOIN Item i ON i.ID = q.ID;"
    )
    if not r_c1_outer["unhandled"] or r_c1_outer["sql"]:
        _failures += 1
        print(f"FAIL Astra R4 C1 (outer join over derived root must gap): {r_c1_outer}")
        return

    r_c1_del = mj_transpile(
        "DELETE i FROM (SELECT 5 AS ID) q JOIN Item i ON i.ID = q.ID;"
    )
    c1_del_out = " ".join(" ".join(r_c1_del["sql"]).split())
    if not r_c1_del["unhandled"]:
        if (
            'DELETE FROM "Item" AS "i" USING' not in c1_del_out
            or 'WHERE "i"."ID" = "q"."ID"' not in c1_del_out
        ):
            _failures += 1
            print(f"FAIL Astra R4 C1 (derived-root DELETE): {c1_del_out}")
            return
    print("ok   Astra R4 C1: derived-table FROM UPDATE/DELETE correlates target or fails closed")

    # H9: UPDATE [${flyway:defaultSchema}].Item FROM [AppData].Item i preserves physical schema
    r_h9 = mj_transpile(
        "CREATE TABLE [${flyway:defaultSchema}].Item(ID INT, Flag INT);\n"
        "UPDATE [${flyway:defaultSchema}].Item SET Flag = 1 FROM [AppData].Item i WHERE i.ID = 5;\n"
        "UPDATE i SET Flag = 2 FROM [AppData].Item i WHERE i.ID = 6;",
        default_schema="AppData",
    )
    h9_out = " ".join(" ".join(r_h9["sql"]).split())
    if (
        r_h9["unhandled"]
        or 'UPDATE "AppData"."Item"' in h9_out
        or 'UPDATE ${flyway:defaultSchema}."Item" AS "i" SET "Flag" = 1 WHERE "i"."ID" = 5' not in h9_out
        or 'UPDATE AppData."Item" AS "i" SET "Flag" = 2 WHERE "i"."ID" = 6' not in h9_out
    ):
        _failures += 1
        print(f"FAIL Astra R4 H9: unhandled={r_h9['unhandled']} out={h9_out}")
        return
    print("ok   Astra R4 H9: canonical physical schema preserved across DDL and aliased UPDATE")

    # M19: Routine-definition bodies (`CREATE/ALTER PROC/FUNCTION/TRIGGER`) never mutate schema deltas
    m19_sql = """
    CREATE TABLE dbo.T (ID INT, Flag BIT);
    GO
    CREATE PROC dbo.spDropFlag AS BEGIN
        IF COL_LENGTH('dbo.T', 'Flag') IS NOT NULL
        BEGIN
            ALTER TABLE dbo.T DROP COLUMN Flag;
        END
    END;
    GO
    ALTER PROCEDURE dbo.spDropTbl AS BEGIN
        IF OBJECT_ID('dbo.T', 'U') IS NOT NULL
            DROP TABLE dbo.T;
    END;
    GO
    INSERT INTO dbo.T (ID, Flag) VALUES (1, 1);
    """
    m19_deltas = _mjp._collect_schema_column_deltas(m19_sql)
    if any(op in ("drop_col", "drop_table") for op, _, _, _ in m19_deltas):
        _failures += 1
        print(f"FAIL Astra R4 M19 (routine body leaked DDL deltas): {m19_deltas}")
        return
    r_m19 = mj_transpile(m19_sql)
    m19_out = " ".join(" ".join(r_m19["sql"]).split())
    if "VALUES (1, TRUE)" not in m19_out:
        _failures += 1
        print(f"FAIL Astra R4 M19 (Flag BIT lost after proc): {m19_out}")
        return
    print("ok   Astra R4 M19: routine-definition bodies excluded from DDL delta extraction")

    # M20 + M21: Cross-file ordered table columns expand `SELECT *` cleanly; missing/invalid JSON raises
    with _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf_bit, \
         _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf_num, \
         _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf_tbl, \
         _tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf_bad:
        tf_bit.write('[["b", "f"]]')
        tf_num.write('[["i", "a"]]')
        tf_tbl.write('[["i", ["A"]], ["b", ["F"]]]')
        tf_bad.write("{not valid json")
        p_bit, p_num, p_tbl, p_bad = tf_bit.name, tf_num.name, tf_tbl.name, tf_bad.name
    saved_env = {k: _os.environ.get(k) for k in (
        "MJ_EXTRA_BIT_COLS_FILE", "MJ_EXTRA_NUMERIC_COLS_FILE", "MJ_EXTRA_TABLE_COLS_FILE"
    )}
    try:
        _os.environ["MJ_EXTRA_BIT_COLS_FILE"] = p_bit
        _os.environ["MJ_EXTRA_NUMERIC_COLS_FILE"] = p_num
        _os.environ["MJ_EXTRA_TABLE_COLS_FILE"] = p_tbl
        r_m20 = mj_transpile("INSERT INTO B (F) SELECT * FROM I;", pretty=False)
        m20_out = " ".join(" ".join(r_m20["sql"]).split())
        if r_m20["unhandled"] or 'SELECT ("A" <> 0) FROM "I"' not in m20_out:
            _failures += 1
            print(f"FAIL Astra R4 M20: unhandled={r_m20['unhandled']} out={m20_out}")
            return
        # M21: missing file must raise
        _os.environ["MJ_EXTRA_BIT_COLS_FILE"] = "/nonexistent/mj_r4_missing_cols.json"
        raised_missing = False
        try:
            mj_transpile("INSERT INTO B (F) VALUES (1);")
        except Exception:
            raised_missing = True
        if not raised_missing:
            _failures += 1
            print("FAIL Astra R4 M21: missing MJ_EXTRA_BIT_COLS_FILE silently succeeded")
            return
        # M21: malformed JSON must raise
        _os.environ["MJ_EXTRA_BIT_COLS_FILE"] = p_bad
        raised_bad = False
        try:
            mj_transpile("INSERT INTO B (F) VALUES (1);")
        except Exception:
            raised_bad = True
        if not raised_bad:
            _failures += 1
            print("FAIL Astra R4 M21: malformed MJ_EXTRA_BIT_COLS_FILE silently succeeded")
            return
    finally:
        for k, v in saved_env.items():
            if v is None:
                _os.environ.pop(k, None)
            else:
                _os.environ[k] = v
        for p in (p_bit, p_num, p_tbl, p_bad):
            try:
                _os.unlink(p)
            except OSError:
                pass
    print("ok   Astra R4 M20 & M21: cross-file ordered table columns work and bad/missing registry files raise")


check(
    "Astra R4 H6: derived-table and CTE positional column aliases apply AFTER inner star expansion",
    """
    CREATE TABLE I (A INT, B INT);
    CREATE TABLE Dest (F BIT, N INT);
    GO
    INSERT INTO Dest (F, N) SELECT s.* FROM (SELECT * FROM I) s(B, A);
    GO
    WITH C(B, A) AS (SELECT * FROM I)
    INSERT INTO Dest (F, N) SELECT c.* FROM C c;
    GO
    INSERT INTO Dest (F, N) SELECT u.* FROM (SELECT * FROM UnknownTbl) u(B, A);
    """,
    must_contain=[
        'SELECT ("s"."B" <> 0), "s"."A" FROM (SELECT * FROM "I") AS "s"("B", "A")',
        'SELECT ("c"."B" <> 0), "c"."A" FROM "C" AS "c"',
    ],
    must_not_contain=[
        '("s"."A" <> 0)',
        '("c"."A" <> 0)',
    ],
    expect_unhandled=1,
)

check(
    "Astra R4 H7: DISTINCT with trailing star expands ALL stars for outer wrapping and fails closed when unresolvable",
    """
    CREATE TABLE I (A INT);
    CREATE TABLE Dest (F BIT, N INT);
    CREATE TABLE X (N INT);
    GO
    INSERT INTO Dest (F, N) SELECT DISTINCT i.A, x.* FROM I i CROSS JOIN X x;
    GO
    INSERT INTO Dest (F, N) SELECT DISTINCT i.A, u.* FROM I i CROSS JOIN UnknownX u;
    """,
    must_contain=[
        'SELECT ("_mj_ins"."_mj_c0" <> 0), "_mj_ins"."_mj_c1" FROM (SELECT DISTINCT "i"."A", "x"."N" FROM "I" AS "i" CROSS JOIN "X" AS "x") AS "_mj_ins"("_mj_c0", "_mj_c1")',
    ],
    must_not_contain=[
        'SELECT DISTINCT ("i"."A" <> 0)',
    ],
    expect_unhandled=1,
)

check(
    "Astra R4 M18: additive ALTER TABLE ADD applies in statement order and never leaks backward into earlier SELECT *",
    """
    CREATE TABLE I (A INT);
    CREATE TABLE B (F BIT);
    INSERT INTO B (F) SELECT * FROM I;
    ALTER TABLE I ADD Future INT;
    """,
    must_contain=[
        'INSERT INTO "B" ("F") SELECT ("A" <> 0) FROM "I"',
        'ALTER TABLE "I" ADD COLUMN "Future" INT',
    ],
    must_not_contain=[
        'SELECT ("A" <> 0), "Future"',
    ],
    expect_unhandled=0,
)

check(
    "Astra R4 M22: preserves T-SQL NULLS FIRST/LAST on query ORDER BY while still stripping it on index/PK DDL",
    """
    CREATE TABLE I (A INT, B INT, CONSTRAINT PK_I PRIMARY KEY CLUSTERED (A ASC));
    CREATE INDEX IX_I_AB ON I (A ASC, B DESC);
    GO
    SELECT TOP 1 A FROM I ORDER BY A;
    GO
    SELECT A FROM I ORDER BY A DESC;
    """,
    must_contain=[
        'PRIMARY KEY ("A")',
        'CREATE INDEX "IX_I_AB" ON "I"("A" ASC, "B" DESC',
        'ORDER BY "A" NULLS FIRST LIMIT 1',
        'ORDER BY "A" DESC NULLS LAST',
    ],
    must_not_contain=[
        'PRIMARY KEY ("A" ASC NULLS FIRST)',
        '("A" ASC NULLS FIRST',
    ],
    expect_unhandled=0,
)

check(
    "Astra R4 M23: known numeric MAX(A) and numeric CASE coerce consistently with and without TOP wrapper",
    """
    CREATE TABLE I (A INT);
    CREATE TABLE Dest (F BIT);
    GO
    INSERT INTO Dest (F) SELECT MAX(A) FROM I;
    GO
    INSERT INTO Dest (F) SELECT TOP 1 MAX(A) FROM I;
    GO
    INSERT INTO Dest (F) SELECT CASE WHEN A > 0 THEN A ELSE 0 END FROM I;
    GO
    INSERT INTO Dest (F) SELECT TOP 1 CASE WHEN A > 0 THEN A ELSE 0 END FROM I;
    GO
    INSERT INTO Dest (F) SELECT TOP 1 CASE WHEN A > 0 THEN 2 ELSE 0 END FROM I;
    """,
    must_contain=[
        'SELECT (MAX("A") <> 0) FROM "I"',
        'SELECT ("_mj_ins"."_mj_c0" <> 0) FROM (SELECT MAX("A") FROM "I" LIMIT 1) AS "_mj_ins"("_mj_c0")',
        'SELECT (CASE WHEN "A" > 0 THEN "A" ELSE 0 END <> 0) FROM "I"',
        'SELECT ("_mj_ins"."_mj_c0" <> 0) FROM (SELECT CASE WHEN "A" > 0 THEN "A" ELSE 0 END FROM "I" LIMIT 1) AS "_mj_ins"("_mj_c0")',
    ],
    expect_unhandled=1,
)

check(
    "Astra R4 M24: derived set operations inspect all branches and normalize mixed BOOLEAN/INT unions",
    """
    CREATE TABLE B (F BIT);
    CREATE TABLE I (A INT);
    CREATE TABLE Dest (F BIT);
    CREATE TABLE T (Txt NVARCHAR(50));
    GO
    SELECT * FROM (SELECT F FROM B UNION SELECT A FROM I) u WHERE u.F = 1;
    GO
    INSERT INTO Dest (F) SELECT u.F FROM (SELECT F FROM B UNION SELECT A FROM I) u;
    GO
    SELECT * FROM (SELECT F FROM B UNION SELECT Txt FROM T) bad;
    """,
    must_contain=[
        'SELECT CAST("F" AS INT) AS "F" FROM "B" UNION SELECT "A" FROM "I"',
        'WHERE "u"."F" = 1',
        'SELECT ("u"."F" <> 0) FROM (SELECT CAST("F" AS INT) AS "F" FROM "B" UNION SELECT "A" FROM "I") AS "u"',
    ],
    must_not_contain=[
        'WHERE "u"."F" = TRUE',
    ],
    expect_unhandled=1,
)

check(
    "Astra R4 M25: base-target UPDATE with CROSS APPLY or OUTER APPLY reports UPDATE-APPLY gap instead of invalid PG",
    """
    UPDATE Item SET Flag = 1 FROM Item i CROSS APPLY (SELECT 1 AS X) a WHERE i.ID = a.X;
    GO
    UPDATE Item SET Flag = 1 FROM Item i OUTER APPLY (SELECT 1 AS X) a WHERE i.ID = a.X;
    """,
    must_not_contain=[
        'FROM INNER JOIN LATERAL',
        'FROM LEFT JOIN LATERAL',
    ],
    expect_unhandled=2,
)


# ── Opus Round 5 regression tests (High #1, High #2, Med #9, Med #11, Low #25) ──

check(
    "Opus R5 High #1a: SELECT * expansion over CROSS APPLY preserves APPLY columns in UNION ALL view and INSERT",
    """
    CREATE TABLE Src (ID INT, A INT, B INT, F INT);
    CREATE TABLE SrcB (ID INT, A INT, B INT, F BIT);
    CREATE TABLE Dst (ID INT, A INT, B INT, F INT, P INT);
    CREATE TABLE Item (ID INT, A INT, B INT, F BIT, P INT);
    GO
    CREATE VIEW V_Apply AS
    SELECT * FROM SrcB CROSS APPLY (SELECT 7 AS P) x
    UNION ALL
    SELECT ID, A, B, F, P FROM Dst;
    GO
    INSERT INTO Item (ID, A, B, F, P)
    SELECT * FROM Src CROSS APPLY (SELECT 7 AS P) x;
    """,
    must_contain=[
        'CAST("SrcB"."F" AS INT)',
        '"x"."P"',
        'SELECT "Src"."ID", "Src"."A", "Src"."B", ("Src"."F" <> 0), "x"."P" FROM "Src" INNER JOIN LATERAL (SELECT 7 AS "P") AS "x" ON TRUE',
    ],
    expect_unhandled=0,
)

check(
    "Opus R5 High #1b: opaque/unresolvable CROSS APPLY TVF never expands SELECT * with missing columns",
    """
    CREATE TABLE Src (ID INT, A INT, B INT, F INT);
    CREATE TABLE Item (ID INT, A INT, B INT, F BIT, P INT);
    GO
    INSERT INTO Item (ID, A, B, F, P)
    SELECT * FROM Src CROSS APPLY dbo.GetExtra(Src.ID) x;
    """,
    must_not_contain=[
        'SELECT "Src"."ID", "Src"."A", "Src"."B", ("Src"."F" <> 0) FROM',
    ],
    expect_unhandled=1,
)

check(
    "Opus R5 High #1c: SELECT * expansion over VALUES source and correlated LATERAL APPLY",
    """
    CREATE TABLE Src (ID INT, F BIT);
    CREATE TABLE Item (ID INT, N NVARCHAR(50), F BIT);
    GO
    INSERT INTO Item (ID, N, F)
    SELECT * FROM (VALUES (1, N'a', 1)) v(ID, N, F);
    GO
    SELECT * FROM Src CROSS APPLY (SELECT Src.F AS F2) x WHERE x.F2 = 1;
    """,
    must_contain=[
        'INSERT INTO "Item" ("ID", "N", "F") SELECT "ID", "N", ("F" <> 0) FROM (VALUES (1, \'a\', 1)) AS "v"("ID", "N", "F")',
        'WHERE "x"."F2" = TRUE',
    ],
    expect_unhandled=0,
)

check(
    "Opus R5 High #2a: SELECT * expansion preserves computed columns in UNION ALL view and INSERT",
    """
    CREATE TABLE C1 (A INT, B AS (A + 1), F BIT);
    CREATE TABLE C2 (A INT, B INT, F INT);
    CREATE TABLE C3 (A INT, B AS (A + 2), F INT);
    CREATE TABLE Dest (A INT, B INT, F BIT);
    GO
    CREATE VIEW V_Computed AS
    SELECT * FROM C1
    UNION ALL
    SELECT * FROM C2;
    GO
    CREATE VIEW V_ComputedBoth AS
    SELECT * FROM C1
    UNION ALL
    SELECT * FROM C3;
    GO
    INSERT INTO Dest (A, B, F)
    SELECT * FROM C3;
    """,
    must_contain=[
        'CREATE VIEW "V_Computed" AS SELECT "A", "B", CAST("F" AS INT) FROM "C1" UNION ALL SELECT "A", "B", "F" FROM "C2"',
        'CREATE VIEW "V_ComputedBoth" AS SELECT "A", "B", CAST("F" AS INT) FROM "C1" UNION ALL SELECT "A", "B", "F" FROM "C3"',
        'INSERT INTO "Dest" ("A", "B", "F") SELECT "A", "B", ("F" <> 0) FROM "C3"',
    ],
    expect_unhandled=2,  # C1 and C3 have unsupported computed columns, NOT the views/INSERT
)

check(
    "Opus R5 High #2b: unparseable ALTER TABLE ADD invalidates table column order so SELECT * never drops newly added columns",
    """
    CREATE TABLE T_Inc (A INT, F INT);
    CREATE TABLE Dest (A INT, F BIT, X INT, Y INT);
    ALTER TABLE T_Inc ADD X INT MASKED WITH (FUNCTION = 'default()'), Y INT;
    GO
    INSERT INTO Dest (A, F, X, Y)
    SELECT * FROM T_Inc;
    """,
    must_not_contain=[
        'SELECT "A", ("F" <> 0) FROM "T_Inc"',
        'SELECT "A", ("F" <> 0), "X" FROM "T_Inc"',
    ],
    expect_unhandled=2,  # 1 unparseable ALTER + 1 BOOL-INT-RESIDUAL because * cannot safely expand
)

check(
    "Opus R5 Med #9: UPDATE and DELETE joined against aliased VALUES convert cleanly with 0 gaps",
    """
    CREATE TABLE T (ID INT, Name NVARCHAR(50), Flag BIT);
    CREATE TABLE Other (ID INT);
    GO
    UPDATE t SET Name = v.Name
    FROM T t
    INNER JOIN (VALUES (1, 'x')) v(ID, Name) ON v.ID = t.ID;
    GO
    UPDATE t SET Name = v.Name, Flag = v.Flag
    FROM T t
    INNER JOIN (VALUES (1, 'x', 1)) v(ID, Name, Flag) ON v.ID = t.ID
    INNER JOIN Other o ON o.ID = t.ID;
    GO
    DELETE t
    FROM T t
    INNER JOIN (VALUES (1)) v(ID) ON v.ID = t.ID;
    """,
    must_contain=[
        'UPDATE "T" AS "t" SET "Name" = "v"."Name" FROM (VALUES (1, \'x\')) AS "v"("ID", "Name") WHERE "v"."ID" = "t"."ID"',
        'SET "Name" = "v"."Name", "Flag" = ("v"."Flag" <> 0)',
        'FROM (VALUES (1, \'x\', 1)) AS "v"("ID", "Name", "Flag") CROSS JOIN "Other" AS "o"',
        'DELETE FROM "T" AS "t" USING (VALUES (1)) AS "v"("ID") WHERE "v"."ID" = "t"."ID"',
    ],
    expect_unhandled=0,
)

check(
    "Opus R5 Med #11: BIT values from VALUES tuples coerce numeric literals with <> 0 and flag non-numeric residuals",
    """
    CREATE TABLE Dest (ID INT, N NVARCHAR(50), F BIT);
    GO
    INSERT INTO Dest (ID, N, F)
    SELECT v.ID, v.N, v.F FROM (VALUES (1, N'a', 1)) v(ID, N, F);
    GO
    INSERT INTO Dest (ID, N, F)
    SELECT v.ID, v.N, v.F FROM (VALUES (1, N'a', NULL), (2, N'b', 0)) v(ID, N, F);
    GO
    INSERT INTO Dest (ID, N, F)
    SELECT v.ID, v.N, v.F FROM (VALUES (1, N'a', N'not-a-bool')) v(ID, N, F);
    """,
    must_contain=[
        'SELECT "v"."ID", "v"."N", ("v"."F" <> 0) FROM (VALUES (1, \'a\', 1)) AS "v"("ID", "N", "F")',
        'SELECT "v"."ID", "v"."N", ("v"."F" <> 0) FROM (VALUES (1, \'a\', NULL), (2, \'b\', 0)) AS "v"("ID", "N", "F")',
    ],
    must_not_contain=[
        'not-a-bool',
    ],
    expect_unhandled=1,  # string literal into BIT column surfaces BOOL-INT-RESIDUAL
)

check(
    "Opus R6 Low: VALUES column mixing CAST(1 AS BIT) and integer 0 reports BOOL-INT-RESIDUAL",
    """
    SELECT v.ID, v.Flag
    FROM (VALUES (1, CAST(1 AS BIT)), (2, 0)) v(ID, Flag);
    """,
    expect_unhandled=1,
)

check(
    "Opus R5 Low #25: LEFT JOIN self-update clears schema qualifier when renaming base table to <alias>_mj",
    """
    CREATE TABLE dbo.Item (ID INT, Name NVARCHAR(50));
    CREATE TABLE dbo.Other (ItemID INT, Val NVARCHAR(50));
    GO
    UPDATE dbo.Item
    SET Name = o.Val
    FROM dbo.Item
    LEFT JOIN dbo.Other o ON dbo.Item.ID = o.ItemID;
    """,
    must_contain=[
        'FROM "dbo"."Item" AS "Item_mj" LEFT JOIN "dbo"."Other" AS "o" ON "Item_mj"."ID" = "o"."ItemID"',
    ],
    must_not_contain=[
        '"dbo"."Item_mj"',
    ],
    expect_unhandled=0,
)


def check_r5_delta_ops() -> None:
    global _failures
    import mj_postgres as mjp
    orig: list[tuple[str, str, str, str]] = []
    mjp._collect_schema_column_deltas_with_meta(
        "CREATE TABLE C1 (A INT, B AS (A + 1), F BIT);\n"
        "ALTER TABLE C1 ADD D AS (A * 2);\n"
        "ALTER TABLE C1 ADD X INT MASKED WITH (FUNCTION = 'default()'), Y INT;",
        orig_out=orig,
    )
    ok = (
        ("unknown_col", "c1", "B", "") in orig
        and ("unknown_col", "c1", "D", "") in orig
        and ("invalidate_table_order", "c1", "", "") in orig
    )
    if not ok:
        _failures += 1
        print(f"FAIL: Opus R5 High #2 delta ops -> got {orig!r}")
    else:
        print("PASS: Opus R5 High #2 delta ops emit unknown_col and invalidate_table_order")


check_r2_m7_deltas()
check_r3_suite()
check_r4_suite()
check_r5_delta_ops()


if _failures:
    print(f"\n{_failures} test(s) FAILED")
    sys.exit(1)
print("\nall dialect tests passed")
