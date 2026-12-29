import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { SqlLoggingSessionImpl } from '../SqlLogger';

describe('SqlLoggingSessionImpl — dialect-aware pretty printing (PG-BUG-01)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-sqllogger-dialect-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('formats PostgreSQL SQL using the postgresql dialect without console.warn stack traces', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const file = path.join(tmpDir, 'pg.sql');
    const session = new SqlLoggingSessionImpl(
      'pg-pretty',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
        retainEmptyLogFiles: true,
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    const pgStatements = [
      `SELECT * FROM __mj."spCreateStateProvince"($1::uuid, $2::varchar, $3::boolean)`,
      `INSERT INTO __mj."AIModelCost" ("ID", "PricePerMillion") VALUES ('11111111-1111-1111-1111-111111111111'::uuid, 1.50) ON CONFLICT ("ID") DO UPDATE SET "PricePerMillion" = EXCLUDED."PricePerMillion"`,
      `DO $mj$ BEGIN PERFORM __mj."spUpdateEntityField"('11111111-1111-1111-1111-111111111111'::uuid); END $mj$`,
    ];

    for (const stmt of pgStatements) {
      await session.LogSqlStatement(stmt, undefined, 'PG test', true);
    }
    await session.dispose();

    const output = fs.readFileSync(file, 'utf8');
    // Must not spam console.warn with sql-formatter T-SQL lexer errors on PostgreSQL syntax
    expect(warnSpy).not.toHaveBeenCalled();
    // PG constructs survive intact
    expect(output).toContain('$1::UUID');
    expect(output).toContain('ON CONFLICT');
    expect(output).toContain('DO $mj$');
  });

  it('continues formatting SQL Server T-SQL using tsql dialect and BEGIN/END post-processing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const file = path.join(tmpDir, 'tsql.sql');
    const session = new SqlLoggingSessionImpl(
      'tsql-pretty',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
        retainEmptyLogFiles: true,
      },
      new SQLServerDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement(
      `IF NOT EXISTS (SELECT 1 FROM [__mj].[Entity] WHERE [ID] = @p0) BEGIN EXEC [__mj].[spCreateEntity] @Name = N'Test'; END`,
      undefined,
      'TSQL test',
      true,
    );
    await session.dispose();

    const output = fs.readFileSync(file, 'utf8');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(output).toContain('BEGIN\n');
    expect(output).toContain('\nEXEC');
    expect(output).toContain('\nEND');
  });

  it('keeps EXEC inside a line comment and ignores apostrophes inside comments (Astra H1)', async () => {
    const file = path.join(tmpDir, 'comment.sql');
    const session = new SqlLoggingSessionImpl(
      'comment',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new SQLServerDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement(
      "SELECT * FROM __mj.T -- EXEC dbo.p\n/* don't break */\nSELECT * FROM __mj.T -- don't split EXEC dbo.q",
      undefined,
      'comment regression',
      true,
    );
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).not.toMatch(/^\s*EXEC dbo\.p/im);
    expect(out).not.toMatch(/^\s*EXEC dbo\.q/im);
    expect(out).toContain('${flyway:defaultSchema}.T');
  });

  it('preserves dollar-quoted scalar strings containing ${...} on PostgreSQL without injecting literal || (Astra M1)', async () => {
    const file = path.join(tmpDir, 'dollar.sql');
    const session = new SqlLoggingSessionImpl(
      'dollar',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement('SELECT $q$${abc}$q$', undefined, 'scalar dollar', true);
    await session.LogSqlStatement("DO $$ BEGIN PERFORM '${xyz}'; END $$", undefined, 'do block', true);
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).not.toContain('${abc}');
    expect(out).not.toContain('${xyz}');
    expect(out).not.toContain("$q$$'||'{abc}$q$");
    expect(out).toContain("E'\\x24{abc}'");
    expect(out).toContain('DO $$');
  });

  it('does not corrupt literal data matching the placeholder mask prefix (Astra L1)', async () => {
    const file = path.join(tmpDir, 'collision.sql');
    const session = new SqlLoggingSessionImpl(
      'collision',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement("SELECT '__mj_fmt_ph_0__' FROM __mj.\"Entity\"", undefined, 'collision test', true);
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).toContain("'__mj_fmt_ph_0__'");
    expect(out).toContain('${flyway:defaultSchema}."Entity"');
  });

  it('replaces double-quoted PG schema identifiers without touching string literals or partial suffixes (Astra Round 2 M2)', async () => {
    const file = path.join(tmpDir, 'm2-schema-tokens.sql');
    const session = new SqlLoggingSessionImpl(
      'm2-schema-tokens',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement(
      `SELECT '__mj.x' FROM "__mj"."T" JOIN other__mj."X" ON TRUE`,
      undefined,
      'm2 tokenizer test',
      true,
    );
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).toContain("'__mj.x'");
    expect(out).not.toContain("'${flyway:defaultSchema}.x'");
    expect(out).toContain('"${flyway:defaultSchema}"."T"');
    expect(out).toContain('other__mj."X"');
    expect(out).not.toContain('other${flyway:defaultSchema}');
  });

  it('rewrites schema qualifiers inside DO $$ bodies, preserves quotes for hyphenated schemas, and leaves table aliases intact (Astra Round 3 H12/M16/L1)', async () => {
    const file = path.join(tmpDir, 'r3-schema-rewrites.sql');
    const session = new SqlLoggingSessionImpl(
      'r3-schema',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    await session.LogSqlStatement(
      `DO $$ BEGIN PERFORM __mj."spUpdateEntityField"('__mj."literal"'); END $$`,
      undefined,
      'H12 DO body',
      true,
    );
    await session.LogSqlStatement(
      `SELECT "__mj"."Name" FROM public."Tag" AS "__mj"`,
      undefined,
      'L1 alias',
      true,
    );
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).toContain('${flyway:defaultSchema}."spUpdateEntityField"');
    expect(out).toContain(`'__mj."literal"'`);
    // L1: table alias "__mj" must not become "${flyway:defaultSchema}"
    expect(out).toContain('"__mj"."Name"');

    // M16: quoted hyphenated schema keeps quotes around placeholder
    const file2 = path.join(tmpDir, 'm16-hyphen.sql');
    const session2 = new SqlLoggingSessionImpl(
      'm16-hyphen',
      file2,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: 'tenant-app',
      },
      new PostgreSQLDialect(),
    );
    await session2.initialize();
    await session2.LogSqlStatement(`SELECT * FROM "tenant-app"."T"`, undefined, 'M16 hyphen', true);
    await session2.dispose();
    const out2 = fs.readFileSync(file2, 'utf8');
    expect(out2).toContain('"${flyway:defaultSchema}"."T"');
  });

  it('rewrites schemas inside single-quoted and E-quoted DO / routine AS bodies while preserving embedded literals and Flyway escapes (Astra Round 4 H11)', async () => {
    // Astra's exact direct repro
    const directSession = new SqlLoggingSessionImpl(
      'h11-direct',
      path.join(tmpDir, 'h11-direct.sql'),
      { defaultSchemaName: '__mj' },
      new PostgreSQLDialect(),
    );
    expect(
      directSession['_applySchemaPlaceholders']("DO 'BEGIN PERFORM __mj.f(); END'", false),
    ).toContain('${flyway:defaultSchema}.f()');

    // Full LogSqlStatement pipeline with BOTH Flyway escaping AND schema placeholder replacement
    for (const prettyPrint of [false, true]) {
      const file = path.join(tmpDir, `h11-full-${prettyPrint}.sql`);
      const session = new SqlLoggingSessionImpl(
        `h11-full-${prettyPrint}`,
        file,
        {
          prettyPrint,
          formatAsMigration: true,
          defaultSchemaName: '__mj',
        },
        new PostgreSQLDialect(),
      );
      await session.initialize();
      await session.LogSqlStatement("DO 'BEGIN PERFORM __mj.f(''${test}''); END'", undefined, 'H11 DO escaped', true);
      await session.LogSqlStatement(
        "DO 'BEGIN PERFORM __mj.f(''__mj.keep''); END'",
        undefined,
        'H11 DO embedded literal',
        true,
      );
      await session.LogSqlStatement(
        "DO E'BEGIN PERFORM __mj.f(\\'__mj.keep\\n${test}\\'); END'",
        undefined,
        'H11 DO E-quoted backslash',
        true,
      );
      await session.LogSqlStatement(
        "CREATE OR REPLACE FUNCTION __mj.\"myFn\"() RETURNS void LANGUAGE plpgsql AS 'BEGIN PERFORM __mj.f(''${v}'', ''__mj.lit''); END'",
        undefined,
        'H11 routine AS',
        true,
      );
      await session.LogSqlStatement(
        "DO LANGUAGE plpgsql 'BEGIN PERFORM __mj.g(); END'",
        undefined,
        'H11 DO LANGUAGE',
        true,
      );
      await session.LogSqlStatement(
        "DO LANGUAGE 'plpgsql' 'BEGIN PERFORM \"__mj\".\"h\"(); END'",
        undefined,
        'H11 DO quoted LANGUAGE',
        true,
      );
      await session.dispose();

      const out = fs.readFileSync(file, 'utf8');
      expect(out).toContain("DO E'BEGIN PERFORM ${flyway:defaultSchema}.f(''\\x24{test}''); END'");
      expect(out).not.toContain('${test}');
      expect(out).not.toContain('${v}');
      expect(out).toContain("DO 'BEGIN PERFORM ${flyway:defaultSchema}.f(''__mj.keep''); END'");
      expect(out).toContain("DO E'BEGIN PERFORM ${flyway:defaultSchema}.f(\\'__mj.keep\\n\\x24{test}\\'); END'");
      expect(out).toMatch(/CREATE OR REPLACE FUNCTION \$\{flyway:defaultSchema\}\."myFn"\s*\(\)/);
      expect(out).toContain("${flyway:defaultSchema}.f(''\\x24{v}'', ''__mj.lit'')");
      expect(out).toContain("DO LANGUAGE plpgsql 'BEGIN PERFORM ${flyway:defaultSchema}.g(); END'");
      expect(out).toContain('DO LANGUAGE \'plpgsql\' \'BEGIN PERFORM "${flyway:defaultSchema}"."h"(); END\'');
    }

    // Newline-continued single-quoted DO body also rewrites schema qualifiers
    const contSession = new SqlLoggingSessionImpl(
      'h11-cont',
      path.join(tmpDir, 'h11-cont.sql'),
      { defaultSchemaName: '__mj' },
      new PostgreSQLDialect(),
    );
    expect(
      contSession['_applySchemaPlaceholders']("DO 'BEGIN '\n'PERFORM __mj.f(''__mj.lit''); END'", false),
    ).toBe("DO 'BEGIN '\n'PERFORM ${flyway:defaultSchema}.f(''__mj.lit''); END'");
  });

  it('tracks aliases by scope, leaves JOIN ON alias predicates untouched, and folds only unquoted PG identifiers (Astra Round 4 M15)', async () => {
    const file = path.join(tmpDir, 'm15-aliases-and-case.sql');
    const session = new SqlLoggingSessionImpl(
      'm15',
      file,
      {
        prettyPrint: false,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );
    await session.initialize();

    // Explicit AS alias in JOIN ON predicate must NOT be rewritten
    await session.LogSqlStatement(
      'SELECT "__mj"."ID" FROM other."T" AS "__mj" JOIN other."Y" AS y ON "__mj"."ID" = y."ID"',
      undefined,
      'M15 explicit AS in JOIN ON',
      true,
    );
    // Implicit alias (no AS) in JOIN ON predicate must NOT be rewritten
    await session.LogSqlStatement(
      'SELECT "__mj"."ID" FROM other."T" "__mj" JOIN other."Y" y ON "__mj"."ID" = y."ID"',
      undefined,
      'M15 implicit alias in JOIN ON',
      true,
    );
    // Real schema + same-named alias in the same query: rewrite FROM/JOIN schemas, preserve column qualifiers
    await session.LogSqlStatement(
      'SELECT "__mj"."ID", EXTRACT(EPOCH FROM "__mj"."CreatedAt") FROM __mj."T" AS "__mj" JOIN __mj."Y" y ON "__mj"."ID" = y."ID"',
      undefined,
      'M15 mixed schema and alias',
      true,
    );
    // Scope isolation: alias inside CTE / statement 1 must not leak to outer query / statement 2
    await session.LogSqlStatement(
      'WITH q AS (SELECT "__mj"."ID" FROM other."T" AS "__mj") SELECT __mj.fn_calc(q."ID") FROM q',
      undefined,
      'M15 CTE scope isolation',
      true,
    );
    await session.LogSqlStatement(
      'SELECT "__mj"."ID" FROM other."T" AS "__mj"; SELECT __mj.fn_after()',
      undefined,
      'M15 statement scope isolation',
      true,
    );
    // Correlated subquery inherits outer alias
    await session.LogSqlStatement(
      'SELECT * FROM other."T" "__mj" WHERE EXISTS (SELECT 1 FROM other."U" u WHERE u."TID" = "__mj"."ID")',
      undefined,
      'M15 correlated subquery',
      true,
    );
    // Unquoted PG case-folding: __MJ folds to __mj and IS rewritten; quoted "__MJ" is distinct and NOT rewritten
    await session.LogSqlStatement(
      'SELECT * FROM __MJ."Table" JOIN "__MJ"."Other" ON TRUE',
      undefined,
      'M15 PG case folding',
      true,
    );
    // CTE followed by DELETE ... USING and comma-separated FROM with same-named alias
    await session.LogSqlStatement(
      'WITH c AS (SELECT 1 AS "ID") DELETE FROM other."T" "__mj" USING __mj."U" u WHERE "__mj"."ID" = u."ID"',
      undefined,
      'M15 CTE DELETE USING',
      true,
    );
    await session.LogSqlStatement(
      'SELECT "__mj"."ID" FROM other."A" a, __mj."B" __MJ WHERE __mj."ID" = a."ID"',
      undefined,
      'M15 comma FROM + folded alias',
      true,
    );
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(out).toContain('FROM other."T" AS "__mj" JOIN other."Y" AS y ON "__mj"."ID" = y."ID";');
    expect(out).toContain('FROM other."T" "__mj" JOIN other."Y" y ON "__mj"."ID" = y."ID";');
    expect(out).toContain(
      'SELECT "__mj"."ID", EXTRACT(EPOCH FROM "__mj"."CreatedAt") FROM ${flyway:defaultSchema}."T" AS "__mj" JOIN ${flyway:defaultSchema}."Y" y ON "__mj"."ID" = y."ID";',
    );
    expect(out).toContain(
      'WITH q AS (SELECT "__mj"."ID" FROM other."T" AS "__mj") SELECT ${flyway:defaultSchema}.fn_calc(q."ID") FROM q;',
    );
    expect(out).toContain('SELECT "__mj"."ID" FROM other."T" AS "__mj"; SELECT ${flyway:defaultSchema}.fn_after();');
    expect(out).toContain('WHERE u."TID" = "__mj"."ID")');
    expect(out).toContain('SELECT * FROM ${flyway:defaultSchema}."Table" JOIN "__MJ"."Other" ON TRUE;');
    expect(out).toContain(
      'WITH c AS (SELECT 1 AS "ID") DELETE FROM other."T" "__mj" USING ${flyway:defaultSchema}."U" u WHERE "__mj"."ID" = u."ID";',
    );
    expect(out).toContain('SELECT "__mj"."ID" FROM other."A" a, ${flyway:defaultSchema}."B" __MJ WHERE __mj."ID" = a."ID";');
  });

  it('places statement terminators outside trailing line comments on both PostgreSQL and SQL Server (Astra Round 4 M16)', async () => {
    for (const [label, dialect, prettyPrint, batchSeparator] of [
      ['pg-pretty', new PostgreSQLDialect(), true, undefined],
      ['pg-raw', new PostgreSQLDialect(), false, undefined],
      ['tsql-pretty', new SQLServerDialect(), true, 'GO'],
      ['tsql-raw', new SQLServerDialect(), false, 'GO'],
    ] as const) {
      const file = path.join(tmpDir, `m16-${label}.sql`);
      const session = new SqlLoggingSessionImpl(
        `m16-${label}`,
        file,
        {
          prettyPrint,
          formatAsMigration: true,
          defaultSchemaName: '__mj',
          batchSeparator,
        },
        dialect,
      );
      await session.initialize();
      await session.LogSqlStatement('SELECT * FROM __mj."T" -- retained\n', undefined, 'first', true);
      await session.LogSqlStatement("SELECT '-- not a comment'", undefined, 'second', true);
      await session.dispose();

      const out = fs.readFileSync(file, 'utf8');
      // Semicolon must NEVER land inside `-- retained;`
      expect(out).not.toContain('-- retained;');
      expect(out).toMatch(/-- retained\r?\n;/);
      // String literal containing `--` must keep its semicolon on the same line
      expect(out).toContain("'-- not a comment';");
    }
  });

  it('merges PostgreSQL newline-continued string literals before pretty-printing so sql-formatter never emits invalid adjacent literals (Round 5 Med #10)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const file = path.join(tmpDir, 'r5-m10-continued-strings.sql');
    const session = new SqlLoggingSessionImpl(
      'r5-m10',
      file,
      {
        prettyPrint: true,
        formatAsMigration: true,
        defaultSchemaName: '__mj',
      },
      new PostgreSQLDialect(),
    );

    await session.initialize();
    // Plain continued string literal
    await session.LogSqlStatement("SELECT 'a'\n'b'", undefined, 'plain', true);
    // Escaped quotes across continuation boundary
    await session.LogSqlStatement("SELECT 'it''s '\n'''ok'''", undefined, 'quotes', true);
    // E'...' escape continuations, including hex/octal boundary hazards and escaped backslashes
    await session.LogSqlStatement("SELECT E'line1\\n'\n'line2'", undefined, 'escape-newline', true);
    await session.LogSqlStatement("SELECT E'\\x4'\n'1'", undefined, 'escape-hex-boundary', true);
    await session.LogSqlStatement("SELECT E'\\1'\n'2'", undefined, 'escape-oct-boundary', true);
    await session.LogSqlStatement("SELECT E'\\\\1'\n'2'", undefined, 'escape-literal-backslash', true);
    await session.LogSqlStatement("SELECT E'\\1'\n''\n'2'", undefined, 'escape-empty-middle', true);
    // U&'...' Unicode continuations with and without UESCAPE
    await session.LogSqlStatement("SELECT U&'d\\0061'\n't\\0061'", undefined, 'unicode-default', true);
    await session.LogSqlStatement("SELECT U&'d!0061'\n't!0061' UESCAPE '!'", undefined, 'unicode-uescape', true);
    // Bit and hex continuations
    await session.LogSqlStatement("SELECT B'10'\n'01', X'ab'\n'cd'", undefined, 'bit-hex', true);
    // Line comment inside continuation gap
    await session.LogSqlStatement("SELECT 'a' -- split note\n'b'", undefined, 'gap-comment', true);
    // Merging `$` + `{` across a seam in migration mode must not create an unescaped Flyway placeholder
    await session.LogSqlStatement("SELECT '$'\n'{secret}', E'a\\$'\n'{esc}'", undefined, 'flyway-seam', true);
    // Continued DO body keeps its rewritten Flyway schema placeholder and merges cleanly
    await session.LogSqlStatement("DO 'BEGIN '\n'PERFORM __mj.f(); END'", undefined, 'continued-do', true);
    await session.dispose();

    const out = fs.readFileSync(file, 'utf8');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(out).not.toContain("'a' 'b'");
    expect(out).toContain("'ab'");
    expect(out).toContain("'it''s ''ok'''");
    expect(out).toContain("E'line1\\nline2'");
    expect(out).toContain("E'\\x041'");
    expect(out).not.toContain("E'\\x41'");
    expect(out).toContain("E'\\0012'");
    expect(out).not.toContain("E'\\12'");
    expect(out).toContain("E'\\\\12'");
    expect(out).toContain("U&'d\\0061t\\0061'");
    expect(out).toContain("U&'d!0061t!0061' UESCAPE '!'");
    expect(out).toContain("B'1001'");
    expect(out).toContain("X'abcd'");
    expect(out).toContain('-- split note');
    expect(out).not.toContain('${secret}');
    expect(out).toContain("E'\\x24{secret}'");
    expect(out).not.toContain('${esc}');
    expect(out).toContain("E'a\\x24{esc}'");
    expect(out).not.toContain("E'a\\\\x24{esc}'");
    expect(out).toContain("DO 'BEGIN PERFORM ${flyway:defaultSchema}.f(); END'");
  });

  it('rewrites schema qualifiers inside PostgreSQL EXECUTE dynamic SQL bodies while keeping data literals and prepared-stmt args untouched (Round 5 Low #26)', async () => {
    for (const prettyPrint of [false, true]) {
      const file = path.join(tmpDir, `r5-l26-execute-${prettyPrint}.sql`);
      const session = new SqlLoggingSessionImpl(
        `r5-l26-${prettyPrint}`,
        file,
        {
          prettyPrint,
          formatAsMigration: true,
          defaultSchemaName: '__mj',
        },
        new PostgreSQLDialect(),
      );

      await session.initialize();
      await session.LogSqlStatement(`EXECUTE 'GRANT SELECT ON __mj."T" TO r'`, undefined, 'direct EXECUTE', true);
      await session.LogSqlStatement(
        `DO $$ BEGIN EXECUTE 'GRANT SELECT ON __mj."T" TO r'; END $$`,
        undefined,
        'DO dollar + EXECUTE plain',
        true,
      );
      await session.LogSqlStatement(
        `DO $$ BEGIN EXECUTE E'GRANT SELECT ON "__mj"."T" TO r'; END $$`,
        undefined,
        'DO dollar + EXECUTE E-string',
        true,
      );
      await session.LogSqlStatement(
        `DO $$ BEGIN EXECUTE $dyn$GRANT SELECT ON __mj."T" TO r$dyn$; END $$`,
        undefined,
        'DO dollar + EXECUTE dollar-string',
        true,
      );
      await session.LogSqlStatement(
        `DO $$ BEGIN EXECUTE 'INSERT INTO __mj."T" ("Note") VALUES (''__mj.keep'')'; END $$`,
        undefined,
        'EXECUTE preserves embedded data literal',
        true,
      );
      await session.LogSqlStatement(
        `DO 'BEGIN EXECUTE ''SELECT * FROM __mj."T" WHERE x = ''''\${v}'''' AND y = ''''__mj.keep''''''; END'`,
        undefined,
        'nested single-quoted DO + EXECUTE preserves Flyway escape and data literal',
        true,
      );
      await session.LogSqlStatement(
        `DO $$ BEGIN EXECUTE format('GRANT SELECT ON __mj."T" TO %I', '__mj.role'); END $$`,
        undefined,
        'EXECUTE format inside DO body',
        true,
      );
      await session.LogSqlStatement(
        `EXECUTE my_prepared_stmt('__mj.arg')`,
        undefined,
        'top-level prepared statement argument stays untouched',
        true,
      );
      await session.dispose();

      const out = fs.readFileSync(file, 'utf8');
      expect(out).toContain(`EXECUTE 'GRANT SELECT ON \${flyway:defaultSchema}."T" TO r';`);
      expect(out).toContain(`DO $$ BEGIN EXECUTE 'GRANT SELECT ON \${flyway:defaultSchema}."T" TO r'; END $$;`);
      expect(out).toContain(`DO $$ BEGIN EXECUTE E'GRANT SELECT ON "\${flyway:defaultSchema}"."T" TO r'; END $$;`);
      expect(out).toContain(`DO $$ BEGIN EXECUTE $dyn$GRANT SELECT ON \${flyway:defaultSchema}."T" TO r$dyn$; END $$;`);
      expect(out).toContain(`DO $$ BEGIN EXECUTE 'INSERT INTO \${flyway:defaultSchema}."T" ("Note") VALUES (''__mj.keep'')'; END $$;`);
      expect(out).toContain(
        `DO E'BEGIN EXECUTE ''SELECT * FROM \${flyway:defaultSchema}."T" WHERE x = ''''\\x24{v}'''' AND y = ''''__mj.keep''''''; END';`,
      );
      expect(out).not.toContain('${v}');
      expect(out).toContain(`DO $$ BEGIN EXECUTE format('GRANT SELECT ON \${flyway:defaultSchema}."T" TO %I', '__mj.role'); END $$;`);
      expect(out).toContain(`'__mj.arg'`);
      expect(out).not.toContain(`'\${flyway:defaultSchema}.arg'`);
    }
  });
});
