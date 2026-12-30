/**
 * Schema placeholder rules, SQL-lexical Open App rewriting (`--app-schema` / `--auto-app-schema`),
 * token verification, and `SQLLogger` migration output tests (#3618).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import type { MJConfig, SyncConfig } from '../config';
import {
  ApplySchemaPlaceholders,
  BuildAppSchemaPlaceholders,
  DiscoverAppSchemaFromRepo,
  OPEN_APP_SCHEMA_MARKER_PREFIX,
  ResolveSchemaPlaceholders,
  RewriteOpenAppMigrationSql,
  ValidateSqlSchemaIdentifier,
  VerifyMigrationSchemaTokens,
} from '../lib/schema-placeholders';
import { SQLLogger } from '../lib/sql-logger';

const APP_RULES = [
  { schema: '__mj', placeholder: '${mjSchema}' },
  { schema: '__mj_BizAppsCommon', placeholder: '${flyway:defaultSchema}' },
];

function syncConfig(sqlLogging: Record<string, unknown>): SyncConfig {
  return { version: '1.0.0', sqlLogging } as SyncConfig;
}

function mjConfig(sqlOutput: unknown, coreSchema?: string): MJConfig {
  return {
    dbHost: 'h',
    dbDatabase: 'd',
    dbUsername: 'u',
    dbPassword: 'p',
    coreSchema,
    SQLOutput: sqlOutput,
  } as MJConfig;
}

describe('BuildAppSchemaPlaceholders', () => {
  it('maps Open App schema to ${flyway:defaultSchema} and core to ${mjSchema}', () => {
    expect(BuildAppSchemaPlaceholders('__mj_BizAppsCommon')).toEqual([
      { schema: '__mj_BizAppsCommon', placeholder: '${flyway:defaultSchema}' },
      { schema: '__mj', placeholder: '${mjSchema}' },
    ]);
  });

  it('works identically for external third-party schema names', () => {
    expect(BuildAppSchemaPlaceholders('acme_crm')).toEqual([
      { schema: 'acme_crm', placeholder: '${flyway:defaultSchema}' },
      { schema: '__mj', placeholder: '${mjSchema}' },
    ]);
  });

  it('maps core schema to ${flyway:defaultSchema} when appSchema equals coreSchema (case-insensitive)', () => {
    expect(BuildAppSchemaPlaceholders('__MJ', '__mj')).toEqual([
      { schema: '__mj', placeholder: '${flyway:defaultSchema}' },
    ]);
  });

  it('throws on blank appSchema', () => {
    expect(() => BuildAppSchemaPlaceholders('   ')).toThrow(/Invalid appSchema/);
  });
});

describe('DiscoverAppSchemaFromRepo', () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-discover-schema-'));
    await fs.ensureDir(path.join(rootDir, '.git'));
  });

  afterEach(async () => {
    await fs.remove(rootDir);
  });

  it('discovers schema from mj-release.json from a nested metadata directory', async () => {
    const nested = path.join(rootDir, 'metadata', 'actions');
    await fs.ensureDir(nested);
    await fs.writeJson(path.join(rootDir, 'mj-release.json'), { schemaVersion: '1.0', schema: '__mj_BizAppsCommon' });

    const discovered = DiscoverAppSchemaFromRepo(nested);
    expect(discovered).toEqual({
      SchemaName: '__mj_BizAppsCommon',
      SourcePath: path.join(rootDir, 'mj-release.json'),
      SourceKind: 'mj-release.json',
    });
  });

  it('discovers schema from mj-app.json release.schema or schema.name', async () => {
    const nested = path.join(rootDir, 'metadata');
    await fs.ensureDir(nested);
    await fs.writeJson(path.join(rootDir, 'mj-app.json'), {
      name: 'acme-crm',
      schema: { name: 'acme_crm' },
    });

    const discovered = DiscoverAppSchemaFromRepo(nested);
    expect(discovered).toEqual({
      SchemaName: 'acme_crm',
      SourcePath: path.join(rootDir, 'mj-app.json'),
      SourceKind: 'mj-app.json',
    });
  });

  it('stops climbing at .git boundary and returns null when neither file exists inside repo', async () => {
    const subRepo = path.join(rootDir, 'child-repo');
    await fs.ensureDir(path.join(subRepo, '.git'));
    await fs.writeJson(path.join(rootDir, 'mj-app.json'), { name: 'outer', schema: { name: 'outer_schema' } });

    expect(DiscoverAppSchemaFromRepo(subRepo)).toBeNull();
  });
});

describe('ResolveSchemaPlaceholders', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-resolve-placeholders-'));
    await fs.ensureDir(path.join(repoDir, '.git'));
  });

  afterEach(async () => {
    await fs.remove(repoDir);
  });

  it('gives explicit options.AppSchema highest precedence over .mj-sync.json and mj.config.cjs', () => {
    const fromMj = mjConfig({ schemaPlaceholders: [{ schema: '__x', placeholder: '${x}' }] });
    expect(
      ResolveSchemaPlaceholders(syncConfig({ schemaPlaceholders: APP_RULES }), fromMj, {
        AppSchema: 'acme_crm',
      }),
    ).toEqual([
      { schema: 'acme_crm', placeholder: '${flyway:defaultSchema}' },
      { schema: '__mj', placeholder: '${mjSchema}' },
    ]);
  });

  it('uses syncConfig.sqlLogging.appSchema before schemaPlaceholders arrays', () => {
    expect(
      ResolveSchemaPlaceholders(syncConfig({ appSchema: 'acme_billing' }), mjConfig({})),
    ).toEqual([
      { schema: 'acme_billing', placeholder: '${flyway:defaultSchema}' },
      { schema: '__mj', placeholder: '${mjSchema}' },
    ]);
  });

  it('uses .mj-sync.json sqlLogging.schemaPlaceholders before mj.config.cjs', () => {
    const fromMj = mjConfig({ schemaPlaceholders: [{ schema: '__x', placeholder: '${x}' }] });
    expect(ResolveSchemaPlaceholders(syncConfig({ schemaPlaceholders: APP_RULES }), fromMj)).toEqual(APP_RULES);
  });

  it('falls back to mj.config.cjs SQLOutput.schemaPlaceholders', () => {
    expect(ResolveSchemaPlaceholders(syncConfig({ enabled: true }), mjConfig({ schemaPlaceholders: APP_RULES }))).toEqual(APP_RULES);
    expect(ResolveSchemaPlaceholders(syncConfig({ schemaPlaceholders: [] }), mjConfig({ schemaPlaceholders: APP_RULES }))).toEqual(APP_RULES);
  });

  it('auto-discovers Open App schema from mj-app.json when AutoAppSchema is true', async () => {
    await fs.writeJson(path.join(repoDir, 'mj-app.json'), {
      name: 'acme-crm',
      schema: { name: 'acme_crm' },
    });
    expect(
      ResolveSchemaPlaceholders(syncConfig({ enabled: true }), mjConfig({}), {
        AutoAppSchema: true,
        SearchDir: repoDir,
      }),
    ).toEqual([
      { schema: 'acme_crm', placeholder: '${flyway:defaultSchema}' },
      { schema: '__mj', placeholder: '${mjSchema}' },
    ]);
  });

  it('returns undefined when AutoAppSchema discovers the core schema itself (__mj)', async () => {
    await fs.writeJson(path.join(repoDir, 'mj-release.json'), { schemaVersion: '1.0', schema: '__mj' });
    expect(
      ResolveSchemaPlaceholders(syncConfig({ enabled: true }), mjConfig({}), {
        AutoAppSchema: true,
        SearchDir: repoDir,
      }),
    ).toBeUndefined();
  });

  it('is undefined when neither has a rule, and drops malformed entries', () => {
    expect(ResolveSchemaPlaceholders(null, null)).toBeUndefined();
    expect(ResolveSchemaPlaceholders(syncConfig({}), mjConfig({ outputDir: 'x' }))).toBeUndefined();
    expect(ResolveSchemaPlaceholders(null, mjConfig('not-an-object'))).toBeUndefined();
    const mixed = [{ schema: '', placeholder: '${a}' }, { schema: '__mj' }, 'text', { schema: '__mj', placeholder: '${mjSchema}' }];
    expect(ResolveSchemaPlaceholders(null, mjConfig({ schemaPlaceholders: mixed }))).toEqual([{ schema: '__mj', placeholder: '${mjSchema}' }]);
  });
});

describe('ApplySchemaPlaceholders (SQL-lexical)', () => {
  it('rewrites the longest schema first whatever the declared order, keeping brackets and quotes', () => {
    const sql = 'EXEC [__mj].spCreateAIPrompt; EXEC [__mj_BizAppsCommon].spCreateWidget; SELECT 1 FROM __mj.Entity JOIN "__mj_BizAppsCommon".Item ON 1=1';
    expect(ApplySchemaPlaceholders(sql, APP_RULES)).toBe(
      'EXEC [${mjSchema}].spCreateAIPrompt; EXEC [${flyway:defaultSchema}].spCreateWidget; SELECT 1 FROM ${mjSchema}.Entity JOIN "${flyway:defaultSchema}".Item ON 1=1',
    );
  });

  it('matches schema identifiers case-insensitively and leaves mismatched delimiters alone', () => {
    const sql = 'EXEC [__MJ_BIZAPPSCOMMON].spCreateWidget; SELECT 1 FROM __mj_bizappscommon.Widget; SELECT [__mj.Broken';
    expect(ApplySchemaPlaceholders(sql, APP_RULES)).toBe(
      'EXEC [${flyway:defaultSchema}].spCreateWidget; SELECT 1 FROM ${flyway:defaultSchema}.Widget; SELECT [__mj.Broken',
    );
  });

  it('leaves a bare schema name, and one that ends a longer word, alone', () => {
    const sql = "SET @Description_abc = N'Tables live in the __mj schema; see my__mj.notes'";
    expect(ApplySchemaPlaceholders(sql, APP_RULES)).toBe(sql);
  });

  it('NEVER rewrites schema references inside SQL string literals or comments', () => {
    const sql = [
      '-- Line comment: [__mj].spCreateAction and __mj_BizAppsCommon.Person',
      '/* Block comment /* nested [__mj_BizAppsCommon].Nested */ [__mj].Outer */',
      "SET @Description_abc = N'User''s doc: see __mj.Entity and [__mj_BizAppsCommon].Person'",
      'EXEC [__mj].spUpdateEntity @Description = @Description_abc;',
    ].join('\n');

    const result = ApplySchemaPlaceholders(sql, APP_RULES);
    expect(result).toContain('-- Line comment: [__mj].spCreateAction and __mj_BizAppsCommon.Person');
    expect(result).toContain('/* Block comment /* nested [__mj_BizAppsCommon].Nested */ [__mj].Outer */');
    expect(result).toContain("N'User''s doc: see __mj.Entity and [__mj_BizAppsCommon].Person'");
    expect(result).toContain('EXEC [${mjSchema}].spUpdateEntity @Description = @Description_abc;');
  });

  it('matches the provider logger: a name after @ or # is a variable or temp table, not a schema', () => {
    const sql = 'SELECT @__mj.x, #__mj.y';
    expect(ApplySchemaPlaceholders(sql, APP_RULES)).toBe(sql);
  });
});

describe('RewriteOpenAppMigrationSql', () => {
  const APP_SCHEMA = '__mj_BizAppsCommon';

  it('rewrites core SP calls emitted as ${flyway:defaultSchema} to ${mjSchema}', () => {
    expect(
      RewriteOpenAppMigrationSql("EXEC [${flyway:defaultSchema}].spCreateAction @Name = N'Test'", APP_SCHEMA),
    ).toBe("EXEC [${mjSchema}].spCreateAction @Name = N'Test'");

    expect(
      RewriteOpenAppMigrationSql('EXEC ${flyway:defaultSchema}.spCreateAction', APP_SCHEMA),
    ).toBe('EXEC ${mjSchema}.spCreateAction');
  });

  it('rewrites app SP calls (bracketed, unbracketed, double-quoted, case-insensitive) to ${flyway:defaultSchema}', () => {
    const input = [
      "EXEC [__mj_BizAppsCommon].spCreatePerson @Name = N'Alice';",
      "EXEC __mj_bizappscommon.spCreateOrg @Name = N'Acme';",
      'EXEC [__MJ_BIZAPPSCOMMON].spUpdatePerson;',
      'SELECT * FROM "__mj_BizAppsCommon"."Person";',
    ].join('\n');

    expect(RewriteOpenAppMigrationSql(input, APP_SCHEMA)).toBe(
      [
        "EXEC [${flyway:defaultSchema}].spCreatePerson @Name = N'Alice';",
        "EXEC ${flyway:defaultSchema}.spCreateOrg @Name = N'Acme';",
        'EXEC [${flyway:defaultSchema}].spUpdatePerson;',
        'SELECT * FROM "${flyway:defaultSchema}"."Person";',
      ].join('\n'),
    );
  });

  it('rewrites mixed core (${flyway:defaultSchema} & literal __mj) and app statements in one pass', () => {
    const input = [
      "EXEC [${flyway:defaultSchema}].spCreateAction @Name = N'Run';",
      'SELECT ID FROM [__mj].Entity;',
      "EXEC [__mj_BizAppsCommon].spCreatePerson @FirstName = N'Ada';",
      'INSERT INTO __mj_BizAppsCommon.PersonTag (ID) SELECT ID FROM __mj.Tag;',
    ].join('\n');

    expect(RewriteOpenAppMigrationSql(input, APP_SCHEMA)).toBe(
      [
        "EXEC [${mjSchema}].spCreateAction @Name = N'Run';",
        'SELECT ID FROM [${mjSchema}].Entity;',
        "EXEC [${flyway:defaultSchema}].spCreatePerson @FirstName = N'Ada';",
        'INSERT INTO ${flyway:defaultSchema}.PersonTag (ID) SELECT ID FROM ${mjSchema}.Tag;',
      ].join('\n'),
    );
  });

  it('NEVER corrupts string literals, N-prefixed escaped quotes, PostgreSQL E/dollar strings, or comments', () => {
    const input = [
      '-- EXEC [${flyway:defaultSchema}].spCreateAction and [__mj_BizAppsCommon].spCreatePerson',
      '/* outer /* [__mj_BizAppsCommon].Inner */ [${flyway:defaultSchema}].Outer */',
      "EXEC [${flyway:defaultSchema}].spCreatePrompt @Text = N'Don''t rewrite [__mj_BizAppsCommon].Person, __mj.Entity, or [${flyway:defaultSchema}].spCreateAction'",
      "SET @PgEsc = E'Escaped \\'quote\\' [__mj_BizAppsCommon].Person and ${flyway:defaultSchema}.Entity';",
      "DO $$ BEGIN PERFORM [__mj_BizAppsCommon].spCreatePerson('Keep __mj_BizAppsCommon.Person'); END $$;",
      "EXEC [__mj_BizAppsCommon].spCreatePerson @Bio = 'Lives in __mj_BizAppsCommon.Person';",
    ].join('\n');

    const output = RewriteOpenAppMigrationSql(input, APP_SCHEMA);
    expect(output).toContain('-- EXEC [${flyway:defaultSchema}].spCreateAction and [__mj_BizAppsCommon].spCreatePerson');
    expect(output).toContain('/* outer /* [__mj_BizAppsCommon].Inner */ [${flyway:defaultSchema}].Outer */');
    expect(output).toContain(
      "EXEC [${mjSchema}].spCreatePrompt @Text = N'Don''t rewrite [__mj_BizAppsCommon].Person, __mj.Entity, or [${flyway:defaultSchema}].spCreateAction'",
    );
    expect(output).toContain("SET @PgEsc = E'Escaped \\'quote\\' [__mj_BizAppsCommon].Person and ${flyway:defaultSchema}.Entity';");
    expect(output).toContain("DO $$ BEGIN PERFORM [${flyway:defaultSchema}].spCreatePerson('Keep __mj_BizAppsCommon.Person'); END $$;");
    expect(output).toContain("EXEC [${flyway:defaultSchema}].spCreatePerson @Bio = 'Lives in __mj_BizAppsCommon.Person';");
  });

  it('is strictly idempotent on mixed SQL, core-only SQL, and marked app-only SQL', () => {
    const mixed = [
      "EXEC [${flyway:defaultSchema}].spCreateAction @Name = N'Run';",
      "EXEC [__mj_BizAppsCommon].spCreatePerson @Name = N'Ada';",
    ].join('\n');
    const mixedOnce = RewriteOpenAppMigrationSql(mixed, APP_SCHEMA);
    const mixedTwice = RewriteOpenAppMigrationSql(mixedOnce, APP_SCHEMA);
    expect(mixedTwice).toBe(mixedOnce);

    const coreOnly = "EXEC [${flyway:defaultSchema}].spCreateAction @Name = N'Run';";
    const coreOnce = RewriteOpenAppMigrationSql(coreOnly, APP_SCHEMA);
    const coreTwice = RewriteOpenAppMigrationSql(coreOnce, APP_SCHEMA);
    expect(coreTwice).toBe(coreOnce);

    const appOnlyMarked = RewriteOpenAppMigrationSql(
      "EXEC [__mj_BizAppsCommon].spCreatePerson @Name = N'Ada';",
      APP_SCHEMA,
      { IncludeMarker: true },
    );
    expect(appOnlyMarked).toContain(`${OPEN_APP_SCHEMA_MARKER_PREFIX} ${APP_SCHEMA}`);
    expect(RewriteOpenAppMigrationSql(appOnlyMarked, APP_SCHEMA, { IncludeMarker: true })).toBe(appOnlyMarked);
  });

  it('is not fooled by ${mjSchema} appearing only inside a string literal', () => {
    const input = "EXEC [${flyway:defaultSchema}].spCreateDoc @Body = N'Docs mention ${mjSchema}.Entity';";
    expect(RewriteOpenAppMigrationSql(input, APP_SCHEMA)).toBe(
      "EXEC [${mjSchema}].spCreateDoc @Body = N'Docs mention ${mjSchema}.Entity';",
    );
  });


  it('C3 regression: SourceAlreadyPlaceholdered preserves app-only ${flyway:defaultSchema} calls without remapping them to ${mjSchema}', () => {
    const appOnlyFromProvider = "EXEC [${flyway:defaultSchema}].spCreatePerson @Name = N'Ada';";
    const rewritten = RewriteOpenAppMigrationSql(appOnlyFromProvider, APP_SCHEMA, {
      SourceAlreadyPlaceholdered: true,
      IncludeMarker: true,
    });
    expect(rewritten).toContain("EXEC [${flyway:defaultSchema}].spCreatePerson @Name = N'Ada';");
    expect(rewritten).not.toContain('${mjSchema}');
    expect(rewritten).toContain(`${OPEN_APP_SCHEMA_MARKER_PREFIX} ${APP_SCHEMA}`);
  });

  it('M7 regression: bracketed/quoted identifiers with apostrophes or dashes do not desync quote scanning', () => {
    const input = 'SELECT [User\'s Name], "col--name" FROM [__mj_BizAppsCommon].Person JOIN [__mj].Entity ON 1=1;';
    expect(RewriteOpenAppMigrationSql(input, APP_SCHEMA)).toBe(
      'SELECT [User\'s Name], "col--name" FROM [${flyway:defaultSchema}].Person JOIN [${mjSchema}].Entity ON 1=1;',
    );
  });

  it('L9 regression: ignores -- mj-app-schema marker inside strings or for a different schema', () => {
    const wrongSchemaMarker = [
      '-- mj-app-schema: some_other_app',
      'EXEC [${flyway:defaultSchema}].spCreateAction;',
    ].join('\n');
    expect(RewriteOpenAppMigrationSql(wrongSchemaMarker, APP_SCHEMA)).toContain('EXEC [${mjSchema}].spCreateAction;');

    const markerInString = [
      "SET @x = N'header",
      '-- mj-app-schema: __mj_BizAppsCommon',
      "';",
      'EXEC [${flyway:defaultSchema}].spCreateAction;',
    ].join('\n');
    expect(RewriteOpenAppMigrationSql(markerInString, APP_SCHEMA)).toContain('EXEC [${mjSchema}].spCreateAction;');
  });

  it('M2 regression: validates SQL schema identifiers and enforces 63-char PostgreSQL limit', () => {
    expect(ValidateSqlSchemaIdentifier('acme_crm')).toBe('acme_crm');
    expect(() => ValidateSqlSchemaIdentifier('a'.repeat(64))).toThrow(/63/);
    expect(() => ValidateSqlSchemaIdentifier('bad; DROP TABLE x')).toThrow(/Invalid/);
  });

  it('keeps ${flyway:defaultSchema} intact for Core MJ when appSchema equals __mj', () => {
    const input = 'EXEC [${flyway:defaultSchema}].spCreateAction; EXEC [__mj].spUpdateEntity;';
    expect(RewriteOpenAppMigrationSql(input, '__mj')).toBe(
      'EXEC [${flyway:defaultSchema}].spCreateAction; EXEC [${flyway:defaultSchema}].spUpdateEntity;',
    );
  });
});

describe('VerifyMigrationSchemaTokens', () => {
  it('passes clean Open App SQL even when string literals and comments mention literal schemas', () => {
    const clean = [
      '-- [__mj_BizAppsCommon].Person and [__mj].Entity in comment',
      "EXEC [${mjSchema}].spCreateAction @Desc = N'See __mj.Entity and __mj_BizAppsCommon.Person';",
      'EXEC [${flyway:defaultSchema}].spCreatePerson;',
    ].join('\n');

    const report = VerifyMigrationSchemaTokens(clean, '__mj_BizAppsCommon');
    expect(report.Valid).toBe(true);
    expect(report.IsOpenApp).toBe(true);
    expect(report.MjSchemaPlaceholderCount).toBe(1);
    expect(report.DefaultSchemaPlaceholderCount).toBe(1);
    expect(report.LeakedCoreSchemaRefs).toEqual([]);
    expect(report.LeakedAppSchemaRefs).toEqual([]);
  });

  it('detects leaked literal core or app schema references in SQL code', () => {
    const leaky = 'EXEC [__mj].spCreateAction;\nEXEC [__mj_BizAppsCommon].spCreatePerson;';
    const report = VerifyMigrationSchemaTokens(leaky, '__mj_BizAppsCommon');
    expect(report.Valid).toBe(false);
    expect(report.LeakedCoreSchemaRefs).toEqual(['[__mj].']);
    expect(report.LeakedAppSchemaRefs).toEqual(['[__mj_BizAppsCommon].']);
  });
});

describe('SQLLogger migration output', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-sql-logger-'));
  });

  afterEach(async () => {
    await fs.remove(dir);
  });

  async function writeWith(
    rules?: typeof APP_RULES,
    appSchemaOptions?: { AppSchema?: string; CoreSchema?: string },
  ): Promise<string> {
    const logger = new SQLLogger(
      syncConfig({ enabled: true, formatAsMigration: true, outputDirectory: dir }),
      rules,
      appSchemaOptions,
    );
    logger.LogStatement("EXEC [__mj].spUpdateEntity @Description = N'in __mj.Entity today'");
    logger.LogStatement('EXEC [__mj_BizAppsCommon].spCreateWidget');
    const file = await logger.WriteLog();
    return fs.readFile(file as string, 'utf8');
  }

  it('applies configured placeholder rules without corrupting string literals', async () => {
    const text = await writeWith(APP_RULES);
    expect(text).toContain("EXEC [${mjSchema}].spUpdateEntity @Description = N'in __mj.Entity today'");
    expect(text).toContain('EXEC [${flyway:defaultSchema}].spCreateWidget');
  });

  it('rewrites both ${flyway:defaultSchema} core calls and literal app schema calls when AppSchema is set', async () => {
    const logger = new SQLLogger(
      syncConfig({ enabled: true, formatAsMigration: true, outputDirectory: dir }),
      undefined,
      { AppSchema: '__mj_BizAppsCommon' },
    );
    logger.LogStatement("EXEC [${flyway:defaultSchema}].spCreateAction @Note = N'Keep __mj_BizAppsCommon.Person literal'");
    logger.LogStatement('EXEC [__mj_BizAppsCommon].spCreatePerson');
    const file = await logger.WriteLog();
    const text = await fs.readFile(file as string, 'utf8');

    expect(text).toContain(`${OPEN_APP_SCHEMA_MARKER_PREFIX} __mj_BizAppsCommon`);
    expect(text).toContain("EXEC [${mjSchema}].spCreateAction @Note = N'Keep __mj_BizAppsCommon.Person literal'");
    expect(text).toContain('EXEC [${flyway:defaultSchema}].spCreatePerson');
    // Re-running RewriteOpenAppMigrationSql on the emitted file is idempotent
    expect(RewriteOpenAppMigrationSql(text, '__mj_BizAppsCommon')).toBe(text);
  });

  it('defaults to __mj -> ${flyway:defaultSchema}, keeping brackets and leaving an app schema alone', async () => {
    const text = await writeWith();
    expect(text).toContain('EXEC [${flyway:defaultSchema}].spUpdateEntity');
    expect(text).toContain('EXEC [__mj_BizAppsCommon].spCreateWidget');
  });
});
