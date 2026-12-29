import { describe, it, expect } from 'vitest';
import { ConvertMigration, ExtractKeptTSQL, IsMetadataSyncLog } from '../MigrationConverter.js';
import type { TSQLToPGTranspiler } from '../MigrationConverter.js';
import { ClassifyBatch } from '../rules/StatementClassifier.js';

/**
 * #5543: an mj-sync log on the split / bake path is converted inline (one DO block per save)
 * instead of becoming a "re-seeded by `mj sync push`" marker, and an Open App's
 * `[${mjSchema}].sp…` core calls convert with the placeholder kept (decision pg.1, A).
 */
const noTranspiler: TSQLToPGTranspiler = {
  async transpile() {
    throw new Error('an mj-sync log must not reach the AST transpiler');
  },
};

/** One mj-sync save of `fields` values against a core entity, as an Open App's log writes it. */
function coreSave(suffix: string, fields: string[]): string {
  const declares = fields.map((f) => `@${f}_${suffix} NVARCHAR(255)`).concat([`@ID_${suffix} UNIQUEIDENTIFIER`]);
  const sets = fields.map((f, i) => `SET\n  @${f}_${suffix} = N'value ${i}'`).concat([
    `SET\n  @ID_${suffix} = (SELECT [ID] FROM [\${mjSchema}].[Entity] WHERE LOWER([Name]) = LOWER(N'Accounts'))`,
  ]);
  const args = fields.map((f) => `@${f} = @${f}_${suffix}`).concat([`@ID = @ID_${suffix}`]);
  return [
    '-- Save MJ: Entities (core SP call only)',
    `DECLARE ${declares.join(',\n')}`,
    sets.join('\n'),
    `EXEC [\${mjSchema}].spUpdateEntity ${args.join(',\n  ')};`,
    '',
  ].join('\n');
}

/** Three core saves carrying 61 values in all — the shape of the bizapps-common occurrence. */
function openAppSyncLog(): string {
  const fields = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
  return [
    '-- MJ sync log (placeholder data)',
    coreSave('a1', fields(20, 'Description')),
    coreSave('b2', fields(20, 'DisplayName')),
    coreSave('c3', fields(18, 'Icon')),
  ].join('\nGO\n');
}

describe('[${mjSchema}] core calls classify as EXEC blocks', () => {
  it('a DECLARE block calling [${mjSchema}].spUpdateEntity is an EXEC_BLOCK once the placeholder is protected', () => {
    // The legacy pipeline protects `[${mjSchema}].` before classification; the classifier then
    // sees a schema-qualified EXEC.
    const batch = coreSave('z9', ['Description']).replaceAll('[${mjSchema}]', '[__mj_core_schema_placeholder__]');
    expect(ClassifyBatch(batch)).toBe('EXEC_BLOCK');
  });
});

describe('mj-sync log on the split path (#5543 item 1)', () => {
  it('is recognised as a sync log', () => {
    expect(IsMetadataSyncLog(ExtractKeptTSQL(openAppSyncLog(), 'V202611042220__v5.60.x__Metadata_Sync.sql'))).toBe(true);
  });

  it('converts every save inline with all its values, not a marker', async () => {
    const r = await ConvertMigration(openAppSyncLog(), 'V202611042220__v5.60.x__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: '__mj_BizAppsCommon',
      coreSchema: '__mj',
      includeHeader: false,
    });
    expect(r.status).toBe('converted');
    expect(r.unhandled).toEqual([]);
    expect(r.pgSQL).not.toMatch(/re-seeded/i);
    expect(r.pgSQL.match(/^DO \$mj\$/gm)).toHaveLength(3);
    // 20 + 20 + 18 field values plus the three IDs: 61 values reach the output.
    expect(r.pgSQL.match(/'value \d+'/g)).toHaveLength(58);
    expect(r.pgSQL.match(/p_ID_(?:a1|b2|c3) :=/g)).toHaveLength(3);
    expect(r.pgSQL).toContain('__mj."spUpdateEntity"');
    expect(r.pgSQL).not.toContain('${mjSchema}');
    expect(r.reconciliation.emittedStatements).toBe(3);
  });

  it('a save the legacy pipeline cannot convert is a reported gap', async () => {
    const broken = '-- Save MJ: Entities (core SP call only)\nPRINT \'not a save\'\n';
    const r = await ConvertMigration(`${openAppSyncLog()}\nGO\n${broken}`, 'V1__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      includeHeader: false,
    });
    expect(r.status).toBe('needs-hand-authoring');
    expect(r.unhandled.some((u) => u.snippet.includes('MISSING SAVES'))).toBe(true);
  });

  it('preserves a default-schema sync save when preserveSchemaPlaceholder is true (Astra H2)', async () => {
    const sql = coreSave('z9', ['Description']).replaceAll('${mjSchema}', '${flyway:defaultSchema}');
    const r = await ConvertMigration(sql, 'V1__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      preserveSchemaPlaceholder: true,
      includeHeader: false,
    });
    expect(r.unhandled).toEqual([]);
    expect(r.reconciliation.emittedStatements).toBe(1);
    expect(r.pgSQL).toContain('DO $mj$');
    expect(r.pgSQL).toContain('${flyway:defaultSchema}');
  });

  it('coerces boolean literals in a default-schema sync INSERT into Entity under preserveSchemaPlaceholder (Astra H2)', async () => {
    const sql = [
      '-- MJ sync log',
      "INSERT INTO [${flyway:defaultSchema}].[Entity] ([ID], [Name], [AllowCreateAPI]) VALUES ('11111111-1111-1111-1111-111111111111', N'Demo', 1);",
    ].join('\n');
    const r = await ConvertMigration(sql, 'V2__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      preserveSchemaPlaceholder: true,
      includeHeader: false,
    });
    expect(r.unhandled).toEqual([]);
    expect(r.pgSQL).toContain('${flyway:defaultSchema}."Entity"');
    expect(r.pgSQL).toContain('TRUE');
    expect(r.pgSQL).not.toMatch(/'Demo',\s*1\s*\)/);
  });

  it('preserves boolean-looking text inside metadata literals and scopes boolean coercion to core schemas (Astra Round 2 H4)', async () => {
    const sql = [
      '-- MJ sync log',
      'UPDATE [${flyway:defaultSchema}].[Entity]',
      `SET [Description] = N'Turn "AllowCreateAPI" = 1 on'`,
      'WHERE [AllowCreateAPI] = 1;',
    ].join('\n');
    const r = await ConvertMigration(sql, 'V2__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: '__mj',
      includeHeader: false,
    });
    expect(r.unhandled).toEqual([]);
    expect(r.pgSQL).toContain(`'Turn "AllowCreateAPI" = 1 on'`);
    expect(r.pgSQL).toMatch(/WHERE\s+"AllowCreateAPI"\s*=\s*TRUE/i);

    // Non-core app."Entity" must NOT have integer column AllowCreateAPI coerced to BOOLEAN
    const appSql = [
      '-- MJ sync log',
      'INSERT INTO [app].[Entity] ([AllowCreateAPI]) VALUES (1);',
    ].join('\n');
    const appRes = await ConvertMigration(appSql, 'V3__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'app',
      coreSchema: '__mj',
      includeHeader: false,
    });
    expect(appRes.pgSQL).toContain('VALUES (1)');
    expect(appRes.pgSQL).not.toContain('VALUES (TRUE)');
  });

  it('uses collision-free sentinel for reserved, hyphenated, and mixed-case schemas in inline sync logs (Astra Round 2 M3)', async () => {
    const baseSql = [
      '-- MJ sync log',
      "INSERT INTO [${flyway:defaultSchema}].[Reorder] ([ID], [orderCount], [Name]) VALUES ('11111111-1111-1111-1111-111111111111', 5, N'Demo');",
    ].join('\n');

    const reservedRes = await ConvertMigration(baseSql, 'V4__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'order',
      includeHeader: true,
    });
    expect(reservedRes.pgSQL).toContain('CREATE SCHEMA IF NOT EXISTS "order";');
    expect(reservedRes.pgSQL).toContain('"order"."Reorder"');
    expect(reservedRes.pgSQL).toContain('"orderCount"');
    expect(reservedRes.pgSQL).not.toContain('Re"order"');
    expect(reservedRes.pgSQL).not.toContain('""order""');

    const hyphenRes = await ConvertMigration(baseSql, 'V5__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'sales-west',
      includeHeader: true,
    });
    expect(hyphenRes.pgSQL).toContain('CREATE SCHEMA IF NOT EXISTS "sales-west";');
    expect(hyphenRes.pgSQL).toContain('"sales-west"."Reorder"');
    expect(hyphenRes.pgSQL).not.toContain('""sales-west""');

    const mixedRes = await ConvertMigration(baseSql, 'V6__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'AppData',
      includeHeader: true,
    });
    expect(mixedRes.pgSQL).toContain('CREATE SCHEMA IF NOT EXISTS AppData;');
    expect(mixedRes.pgSQL).toContain('AppData."Reorder"');
    expect(mixedRes.pgSQL).not.toContain('"AppData"."Reorder"');
  });

  it('normalizes SchemaName registration literals consistently in inline sync logs (Astra Round 3 M22/M24)', async () => {
    // M24: Inline sync log folds unquoted AppData -> appdata in Entity SchemaName while keeping quoted ORDER intact
    const syncInsertAppData = [
      '-- MJ sync log',
      "INSERT INTO [${mjSchema}].[Entity] ([ID], [Name], [SchemaName]) VALUES ('11111111-1111-4111-8111-111111111111', N'Items', N'${flyway:defaultSchema}');",
    ].join('\n');
    const appDataRes = await ConvertMigration(syncInsertAppData, 'V7__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'AppData',
      coreSchema: '__mj',
      includeHeader: false,
    });
    expect(appDataRes.pgSQL).toContain("'appdata'");
    expect(appDataRes.pgSQL).not.toContain("'AppData'");

    const orderRes = await ConvertMigration(syncInsertAppData, 'V8__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'ORDER',
      coreSchema: '__mj',
      includeHeader: false,
    });
    expect(orderRes.pgSQL).toContain("'ORDER'");

    // M22: OpenApp sync log with schema='app' & preserveSchemaPlaceholder=true must NOT coerce app.Entity.AllowCreateAPI
    const openAppPreserveSql = [
      '-- MJ sync log',
      'INSERT INTO [${flyway:defaultSchema}].[Entity] ([AllowCreateAPI]) VALUES (1);',
    ].join('\n');
    const preserveRes = await ConvertMigration(openAppPreserveSql, 'V9__Metadata_Sync.sql', {
      transpiler: noTranspiler,
      schema: 'app',
      coreSchema: '__mj',
      preserveSchemaPlaceholder: true,
      includeHeader: false,
    });
    expect(preserveRes.pgSQL).toContain('VALUES (1)');
    expect(preserveRes.pgSQL).not.toContain('VALUES (TRUE)');
  });
});
