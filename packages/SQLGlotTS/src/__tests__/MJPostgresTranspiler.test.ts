import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { execFileSync, execSync } from 'node:child_process';
import { MJPostgresTranspiler } from '../MJPostgresTranspiler.js';

/**
 * Integration tests for MJPostgresTranspiler (one-shot mj_postgres.py invocation).
 * Require Python 3 with sqlglot installed; skipped (with a warning) otherwise.
 */

let pythonAvailable = false;
const pythonPath = process.env.MJ_SQLGLOT_PYTHON ?? 'python3';
const hasSqlGlotPython = (() => {
  try {
    execFileSync(pythonPath, ['-c', 'import sqlglot'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

beforeAll(() => {
  try {
    execSync(`${pythonPath} -c "import sqlglot"`, { stdio: 'pipe' });
    pythonAvailable = true;
  } catch {
    console.warn('Skipping MJPostgresTranspiler tests: Python/sqlglot not available');
  }
});

describe('MJPostgresTranspiler', () => {
  it('transpiles a CREATE TABLE with MJ type mappings', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const result = await t.transpile(
      'CREATE TABLE [${flyway:defaultSchema}].[Widget] ([ID] UNIQUEIDENTIFIER NOT NULL, [Name] NVARCHAR(100) NOT NULL);',
    );
    expect(result.unhandled).toHaveLength(0);
    expect(result.sql.join('\n')).toContain('UUID');
    expect(result.sql.join('\n')).toContain('${flyway:defaultSchema}');
  }, 30000);

  it('reports unhandled statements instead of dropping them', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const result = await t.transpile('DECLARE @x INT = 5;');
    expect(result.unhandled.length).toBeGreaterThan(0);
    expect(result.unhandled[0]).toHaveProperty('kind');
    expect(result.unhandled[0]).toHaveProperty('snippet');
  }, 30000);

  it('collects BIT columns for the cross-file registry', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const cols = await t.collectBitColumns(
      'CREATE TABLE [${flyway:defaultSchema}].[U] ([IsActive] BIT NOT NULL DEFAULT ((1)));',
    );
    expect(cols.length).toBeGreaterThan(0);
  }, 30000);

  it('coerces seed INSERT 1/0 to TRUE/FALSE via extraBitColumns', async () => {
    if (!pythonAvailable) return;
    const reg = new MJPostgresTranspiler({ pythonPath });
    const cols = await reg.collectBitColumns(
      'CREATE TABLE [${flyway:defaultSchema}].[U] ([ID] INT NOT NULL, [IsActive] BIT NOT NULL);',
    );
    const t = new MJPostgresTranspiler({ pythonPath, extraBitColumns: cols });
    const result = await t.transpile("INSERT INTO [${flyway:defaultSchema}].[U] ([ID], [IsActive]) VALUES (1, 1);");
    expect(result.sql.join('\n')).toMatch(/TRUE/i);
  }, 30000);

  it('emits ON ROUTINE and unquoted PUBLIC for T-SQL GRANT and REVOKE EXECUTE statements', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const result = await t.transpile(
      'REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateWidget] FROM PUBLIC;\nGRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateWidget] TO [cdp_UI];\nREVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteWidget] FROM [cdp_Integration];',
    );
    expect(result.unhandled).toHaveLength(0);
    const out = result.sql.join('\n');
    expect(out).toMatch(/REVOKE EXECUTE ON ROUTINE\s+\$\{flyway:defaultSchema\}\."spUpdateWidget"\s+FROM\s+PUBLIC\b/i);
    expect(out).not.toContain('"PUBLIC"');
    expect(out).toMatch(/GRANT EXECUTE ON ROUTINE\s+\$\{flyway:defaultSchema\}\."spUpdateWidget"\s+TO\s+"cdp_UI"/i);
    expect(out).toMatch(/REVOKE EXECUTE ON ROUTINE\s+\$\{flyway:defaultSchema\}\."spDeleteWidget"\s+FROM\s+"cdp_Integration"/i);
  }, 30000);

  it('wraps IF OBJECT_ID-guarded table, view, and procedure GRANT/REVOKE blocks in safe PG DO blocks', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const result = await t.transpile(`
IF OBJECT_ID(N'[\${flyway:defaultSchema}].[Widget]', N'U') IS NOT NULL
BEGIN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON [\${flyway:defaultSchema}].[Widget] FROM PUBLIC;
    REVOKE DELETE ON [\${flyway:defaultSchema}].[Widget] FROM [cdp_UI];
END;
IF OBJECT_ID(N'[\${flyway:defaultSchema}].[vwWidgets]', N'V') IS NOT NULL
BEGIN
    REVOKE SELECT ON [\${flyway:defaultSchema}].[vwWidgets] FROM PUBLIC;
    GRANT SELECT ON [\${flyway:defaultSchema}].[vwWidgets] TO [cdp_UI];
END;
IF OBJECT_ID(N'[\${flyway:defaultSchema}].[spDeleteWidget]', N'P') IS NOT NULL
BEGIN
    REVOKE EXECUTE ON [\${flyway:defaultSchema}].[spDeleteWidget] FROM PUBLIC;
    REVOKE EXECUTE ON [\${flyway:defaultSchema}].[spDeleteWidget] FROM [cdp_Developer], [cdp_Integration];
END;
`);
    expect(result.unhandled).toHaveLength(0);
    const out = result.sql.join('\n');
    expect(out).toContain(`IF to_regclass('\${flyway:defaultSchema}."Widget"') IS NOT NULL THEN`);
    expect(out).toContain(`IF to_regclass('\${flyway:defaultSchema}."vwWidgets"') IS NOT NULL THEN`);
    expect(out).toContain(`EXCEPTION WHEN undefined_object OR undefined_table THEN NULL;`);
    expect(out).toContain(`SELECT p.oid::regprocedure AS sig`);
    expect(out).toContain(`WHERE n.oid = to_regnamespace('\${flyway:defaultSchema}') AND p.proname = 'spDeleteWidget'`);
    expect(out).toContain(`REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC`);
    expect(out).toContain(`REVOKE EXECUTE ON ROUTINE %s FROM "cdp_Developer", "cdp_Integration"`);
  }, 30000);

  it('transpiles PERSISTED UUID computed columns to STORED and rejects untyped/non-persisted computed columns', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath });
    const supported = await t.transpile(
      "ALTER TABLE [${flyway:defaultSchema}].[Conversation] ADD [LinkedRecordUUID] AS (TRY_CONVERT(UNIQUEIDENTIFIER, CASE WHEN LOWER([LinkedRecordID]) LIKE N'id|%' THEN SUBSTRING([LinkedRecordID], 4, 37) ELSE [LinkedRecordID] END)) PERSISTED;",
    );
    expect(supported.unhandled).toHaveLength(0);
    const out = supported.sql.join('\n');
    expect(out).toContain('ADD COLUMN "LinkedRecordUUID" UUID GENERATED ALWAYS AS');
    expect(out).toContain('~*');
    expect(out).toContain('STORED');

    const nonPersisted = await t.transpile(
      'ALTER TABLE [${flyway:defaultSchema}].[Conversation] ADD [LinkedRecordUUID] AS (TRY_CONVERT(UNIQUEIDENTIFIER, [LinkedRecordID]));',
    );
    expect(nonPersisted.unhandled.map((u) => u.kind)).toContain('COMPUTED-COLUMN');

    const untyped = await t.transpile(
      'ALTER TABLE [${flyway:defaultSchema}].[Invoice] ADD [Total] AS ([Qty] * [Price]) PERSISTED;',
    );
    expect(untyped.unhandled.map((u) => u.kind)).toContain('COMPUTED-COLUMN');
  }, 30000);

  it('fails with actionable guidance for a missing interpreter', async () => {
    const t = new MJPostgresTranspiler({ pythonPath: '/nonexistent/python3' });
    await expect(t.transpile('SELECT 1;')).rejects.toThrow(/interpreter.*not found|MJ_SQLGLOT_PYTHON/);
  }, 10000);
});

describe('MJPostgresTranspiler — extending the BIT registry after construction (issue #3839)', () => {
  it('coerces 0/1 to boolean for a table the registry learned about LATE', async () => {
    if (!pythonAvailable) return;
    // The constructor registry is collected from the migration set's own baseline, which never
    // declares MJ core's tables — so an Open App seeding __mj.EntityField had no type information
    // for AllowsNull and emitted a bare 1, which PostgreSQL rejects against a BOOLEAN column.
    // A caller holding a live connection supplies the authoritative set afterwards.
    const t = new MJPostgresTranspiler({ pythonPath });
    const sql = "INSERT INTO [__mj].[EntityField] ([ID],[AllowsNull]) VALUES ('a', 1);";

    const before = await t.transpile(sql);
    expect(before.sql.join('\n')).toContain('1');

    t.addExtraBitColumns([['entityfield', 'allowsnull']]);
    const after = await t.transpile(sql);
    expect(after.sql.join('\n')).toMatch(/TRUE/i);
  });

  it('is a no-op for an empty list and de-duplicates repeats', async () => {
    if (!pythonAvailable) return;
    const t = new MJPostgresTranspiler({ pythonPath, extraBitColumns: [['entityfield', 'allowsnull']] });
    t.addExtraBitColumns([]);
    t.addExtraBitColumns([
      ['entityfield', 'allowsnull'],
      ['entityfield', 'isvirtual'],
    ]);
    const r = await t.transpile("INSERT INTO [__mj].[EntityField] ([ID],[IsVirtual]) VALUES ('a', 0);");
    expect(r.sql.join('\n')).toMatch(/FALSE/i);
  });

  it.skipIf(!hasSqlGlotPython)(
    'protects and restores bare ${mjSchema} in Open App CREATE TABLE FKs alongside ${flyway:defaultSchema} (issue #7618)',
    async () => {
      const t = new MJPostgresTranspiler({ pythonPath });
      const r = await t.transpile(
        'CREATE TABLE ${flyway:defaultSchema}.SocialPostPublishAttempt (ID UNIQUEIDENTIFIER NOT NULL, ResolvedByUserID UNIQUEIDENTIFIER NULL, CONSTRAINT FK_Attempt_User FOREIGN KEY (ResolvedByUserID) REFERENCES ${mjSchema}.[User](ID) ON DELETE NO ACTION);',
      );
      expect(r.unhandled).toEqual([]);
      const sql = r.sql.join('\n');
      expect(sql).toContain('CREATE TABLE ${flyway:defaultSchema}."SocialPostPublishAttempt"');
      expect(sql).toContain('REFERENCES ${mjSchema}."User"');
      expect(sql).not.toContain('__mj_flyway_');
    },
    30000,
  );

  it.skipIf(!hasSqlGlotPython)(
    'resolves catalog-guard schemas via to_regnamespace / to_regclass matching DDL quoting (issue #7670)',
    async () => {
      const t = new MJPostgresTranspiler({ pythonPath });
      const r = await t.transpile([
        "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('[${mjSchema}_BizAppsCommon].[Person]') AND name = 'Bio') BEGIN ALTER TABLE [${mjSchema}_BizAppsCommon].[Person] ADD [Bio] NVARCHAR(100) NULL; END",
        'GO',
        "IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('[__mj_UDT].[Foo]') AND name = 'Bar') BEGIN ALTER TABLE [__mj_UDT].[Foo] ADD [Bar] INT NULL; END",
      ].join('\n'));
      expect(r.unhandled).toEqual([]);
      const sql = r.sql.join('\n');
      expect(sql).toContain("table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('${mjSchema}_BizAppsCommon'))");
      expect(sql).toContain('table_schema = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace(\'"__mj_UDT"\'))');
      expect(sql).not.toContain('::text');
    },
    30000,
  );
});

describe('MJPostgresTranspiler — timeout resolution & validation (issue #5363)', () => {
  const originalEnvTimeout = process.env.MJ_SQLGLOT_TIMEOUT_MS;

  afterEach(() => {
    if (originalEnvTimeout === undefined) {
      delete process.env.MJ_SQLGLOT_TIMEOUT_MS;
    } else {
      process.env.MJ_SQLGLOT_TIMEOUT_MS = originalEnvTimeout;
    }
  });

  it('defaults to 120000ms when neither option nor MJ_SQLGLOT_TIMEOUT_MS is set', () => {
    delete process.env.MJ_SQLGLOT_TIMEOUT_MS;
    const t = new MJPostgresTranspiler();
    expect(t.TimeoutMs).toBe(120_000);
  });

  it('reads MJ_SQLGLOT_TIMEOUT_MS when options.timeoutMs is omitted', () => {
    process.env.MJ_SQLGLOT_TIMEOUT_MS = '300000';
    const t = new MJPostgresTranspiler();
    expect(t.TimeoutMs).toBe(300_000);
  });

  it('prefers options.timeoutMs over MJ_SQLGLOT_TIMEOUT_MS', () => {
    process.env.MJ_SQLGLOT_TIMEOUT_MS = '300000';
    const t = new MJPostgresTranspiler({ timeoutMs: 45_000 });
    expect(t.TimeoutMs).toBe(45_000);
  });

  it('falls back to 120000ms when MJ_SQLGLOT_TIMEOUT_MS is empty or whitespace', () => {
    process.env.MJ_SQLGLOT_TIMEOUT_MS = '   ';
    const t = new MJPostgresTranspiler();
    expect(t.TimeoutMs).toBe(120_000);
  });

  it('throws a clear error on invalid options.timeoutMs values', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new MJPostgresTranspiler({ timeoutMs: bad })).toThrow(/options\.timeoutMs.*positive finite integer/i);
    }
  });

  it('throws a clear error on invalid MJ_SQLGLOT_TIMEOUT_MS env values', () => {
    for (const bad of ['0', '-500', '12.5', 'abc', '100ms', 'Infinity']) {
      process.env.MJ_SQLGLOT_TIMEOUT_MS = bad;
      expect(() => new MJPostgresTranspiler()).toThrow(/MJ_SQLGLOT_TIMEOUT_MS.*positive finite integer/i);
    }
  });

  it.skipIf(!hasSqlGlotPython)(
    'includes effective timeout and --transpile-timeout / MJ_SQLGLOT_TIMEOUT_MS guidance on timeout',
    async () => {
      const t = new MJPostgresTranspiler({ pythonPath, timeoutMs: 1 });
      await expect(t.Transpile('SELECT 1;')).rejects.toThrow(
        /timed out after 1ms\. Increase it via --transpile-timeout <ms> or MJ_SQLGLOT_TIMEOUT_MS\./,
      );
    },
    10000,
  );
});
