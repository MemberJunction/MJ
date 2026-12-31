import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import Export from '../commands/export.js';
import { SQLServerDriver } from '../drivers/SQLServerDriver.js';
import { PluginManager } from '../plugins/PluginManager.js';
import { GetPIISecurityAdvisorData } from '../plugins/pii-security-advisor/index.js';
import type { AutoDocExporterOptions, AutoDocPluginContext } from '../plugins/types.js';
import { StateManager } from '../state/StateManager.js';
import type { ColumnDefinition, TableDefinition } from '../types/state.js';

const EMAIL = 'alice@example.org';
const SSN = '457-56-8231';
const CARD = '4111111111111111';

function column(name: string, dataType = 'nvarchar(max)', description?: string): ColumnDefinition {
  return { name, dataType, description, isPrimaryKey: false, isForeignKey: false, isNullable: true, descriptionIterations: [] };
}

function table(name: string, columns: ColumnDefinition[]): TableDefinition {
  return { name, columns, rowCount: 20, dependsOn: [], dependents: [], descriptionIterations: [] };
}

function sample(...values: (string | null | number)[]) {
  return { success: true, data: values.map(value => ({ value })) };
}

async function fixture(
  columns: ColumnDefinition[] = [column('Email')],
  options: AutoDocPluginContext['Options'] = {},
  provider: AutoDocExporterOptions['Provider'] = 'sqlserver'
) {
  const manager = new PluginManager();
  await manager.Load([{ Name: 'IndexAdvisor', Enabled: false }, { Name: 'PIISecurityAdvisor', Options: options }]);
  const state = new StateManager('').CreateInitialState('example', 'localhost');
  state.database.provider = provider;
  state.schemas = [{ name: 'dbo', tables: [table('People', columns)], descriptionIterations: [] }];
  const logs: string[] = [];
  const driver = new SQLServerDriver({ provider, database: 'example', host: 'localhost', password: '' });
  const query = vi.spyOn(driver, 'executeQuery').mockResolvedValue(sample(EMAIL));
  const context = {
    State: state, Driver: driver, Log: (message: string) => logs.push(message), RunFolder: '',
    Config: {
      version: '1', schemas: {}, tables: {},
      database: { provider, server: '', database: 'example', user: '', password: '' },
      ai: { provider: 'openai' as const, model: '', apiKey: '' },
      output: { stateFile: '', sqlFile: '', markdownFile: '' },
      analysis: {
        cardinalityThreshold: 0, sampleSize: 0, includeStatistics: false, includePatternAnalysis: false,
        convergence: { maxIterations: 0, stabilityWindow: 0, confidenceThreshold: 0 },
        backpropagation: { enabled: false, maxDepth: 0 },
        sanityChecks: { dependencyLevel: false, schemaLevel: false, crossSchema: false }
      }
    }
  };
  const run = () => manager.RunHook('PostRun', context);
  const files = () => manager.GetExporters().flatMap(e => e.Generate(state, { Provider: provider }));
  return { manager, state, query, logs, context, run, files };
}

describe('PIISecurityAdvisor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('only loads and exposes its two formats when enabled', async () => {
    const manager = new PluginManager();
    await manager.Load([]);
    expect(manager.Plugins.map(plugin => plugin.Entry.Name)).not.toContain('PIISecurityAdvisor');
    const enabled = await fixture();
    expect(enabled.manager.GetExporters().map(e => e.Format)).toEqual(['pii-compliance-report', 'mj-security-metadata']);
    expect(enabled.files()).toEqual([]);
  });

  it('keeps sampled values, detector payloads and driver errors out of state, log and every export', async () => {
    const { state, logs, query, run, files } = await fixture([column('Email'), column('Card'), column('SSN'), column('Notes')]);
    query.mockResolvedValueOnce(sample(EMAIL, SSN))
      .mockResolvedValueOnce(sample(CARD))
      .mockRejectedValueOnce(new Error(SSN))
      .mockResolvedValueOnce({ success: false, errorMessage: EMAIL });
    await run();
    expect(files()).toHaveLength(3);
    expect(state.plugins?.PIISecurityAdvisor.Data).toMatchObject({ ColumnsFailed: 2, ColumnsAnalyzed: 2 });
    const serialized = JSON.stringify({ state, logs, exports: files() });
    for (const value of [EMAIL, SSN, CARD, 'RawValue', 'Spans', 'ContextWords']) {
      expect(serialized).not.toContain(value);
    }
  });

  it.each([
    ['sqlserver', ']', 'SELECT TOP 3 [E]]mail] AS value FROM [d]]bo].[P]]eople] WHERE [E]]mail] IS NOT NULL'],
    ['postgresql', '"', 'SELECT "E""mail" AS value FROM "d""bo"."P""eople" WHERE "E""mail" IS NOT NULL LIMIT 3'],
    ['mysql', '`', 'SELECT `E``mail` AS value FROM `d``bo`.`P``eople` WHERE `E``mail` IS NOT NULL LIMIT 3']
  ] as const)('quotes all three %s identifiers and respects the row limit', async (provider, quote, expected) => {
    const { state, query, run } = await fixture([column('E' + quote + 'mail')], { SampleRowsPerColumn: 3 }, provider);
    state.schemas[0].name = 'd' + quote + 'bo';
    state.schemas[0].tables[0].name = 'P' + quote + 'eople';
    query.mockResolvedValueOnce(sample(EMAIL, EMAIL, EMAIL, CARD));
    await run();
    expect(query).toHaveBeenCalledExactlyOnceWith(expected);
    expect(GetPIISecurityAdvisorData(state)?.Findings[0]).toMatchObject({ SampleCount: 3, DetectedTypes: ['EMAIL_ADDRESS'] });
  });

  it('uses the local detector with table, column and description context, counting rows once and ignoring blanks', async () => {
    const detect = vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch');
    const { state, query, run } = await fixture([column('Reference', 'varchar(100)', 'ssn'), column('Empty', 'char(3)')]);
    const digits = SSN.replaceAll('-', '');
    query.mockResolvedValueOnce(sample(null, 5, '', ' ', digits, EMAIL + ' ' + CARD, 'normal', 'normal'))
      .mockResolvedValueOnce(sample(null, '\t'));
    await run();
    expect(query.mock.calls[0][0]).toContain('SELECT TOP 100');
    expect(detect).toHaveBeenCalledExactlyOnceWith(
      [digits, EMAIL + ' ' + CARD, 'normal', 'normal'],
      { ContextWords: ['People', 'Reference', 'ssn'], Profile: 'StructuredPII', IncludeRawValue: false, IncludeTrace: false }
    );
    expect(GetPIISecurityAdvisorData(state)?.Findings).toEqual([{
      SchemaName: 'dbo', TableName: 'People', ColumnName: 'Reference',
      DetectedTypes: ['CREDIT_CARD', 'EMAIL_ADDRESS', 'US_SSN'], ComplianceTags: ['HIPAA', 'PCI_DSS', 'GDPR'],
      HitCount: 2, SampleCount: 4, HitRate: 0.5, NamePrior: 0.75, Confidence: 0.375
    }]);
  });

  it('respects schema, qualified and bare table exclusions and applies the per-table limit after type checks', async () => {
    const columns = [column('ID', 'int'), column('Blob', 'varbinary(max)'), column('Email', 'character varying'), column('More')];
    const { state, query, run } = await fixture(columns, {
      MaxColumnsPerTable: 1, ExcludeSchemas: ['ARCHIVE'], ExcludeTables: ['dbo.Skipped', 'logs']
    });
    state.schemas[0].tables.push(table('Skipped', columns), table('Logs', columns));
    state.schemas.push({ name: 'archive', tables: [table('People', columns)], descriptionIterations: [] },
      { name: 'sales', tables: [table('Skipped', columns), table('Logs', columns)], descriptionIterations: [] });
    await run();
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain('[Email] AS value FROM [dbo].[People]');
    expect(query.mock.calls[1][0]).toContain('[Email] AS value FROM [sales].[Skipped]');
  });

  it('applies the selected profile and never persists a detector exception', async () => {
    const { state, logs, files, run } = await fixture([column('Notes'), column('Email')], { Profile: 'CredentialsOnly' });
    vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch').mockRejectedValueOnce(new Error(SSN));
    await run();
    expect(GetPIISecurityAdvisorData(state)).toMatchObject({ ColumnsAnalyzed: 1, ColumnsFailed: 1, Findings: [] });
    expect(JSON.stringify([state, logs, files()])).not.toContain(SSN);
  });

  it('reports fail-closed detection failures without inventing findings', async () => {
    const { state, run, files } = await fixture(undefined, { Profile: 'HIPAA_SafeHarbor' });
    await run();
    expect(GetPIISecurityAdvisorData(state)).toMatchObject({ ColumnsAnalyzed: 0, ColumnsFailed: 1, Findings: [] });
    expect(files()[0].Content).toContain('1 failed');
    expect(JSON.parse(files()[2].Content)).toEqual([]);
  });

  it.each([
    { SampleRowsPerColumn: '10' }, { SampleRowsPerColumn: -1 }, { SampleRowsPerColumn: 1.5 },
    { MaxColumnsPerTable: -1 }, { MinConfidence: 2 }, { MinHitRate: -1 }, { Profile: 'misspelled' }, { ExcludeTables: [null] }
  ])('rejects invalid options before sampling %j', async options => {
    const { state, query, run, files } = await fixture(undefined, options);
    await run();
    expect(state.plugins?.PIISecurityAdvisor.Runs[0].Success).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(files()).toEqual([]);
  });

  it('does not offer stale proposals after a failed resume without a driver', async () => {
    const { state, manager, context, run, files } = await fixture();
    await run();
    expect(GetPIISecurityAdvisorData(state)?.Findings).toHaveLength(1);
    await manager.RunHook('PostRun', { ...context, Driver: undefined });
    expect(state.plugins?.PIISecurityAdvisor.Runs[1].Success).toBe(false);
    expect(files()).toEqual([]);
  });

  it('exports from a saved state without a config, resampling or copying other phases’ data', async () => {
    const { state, query, run, files } = await fixture([column('Email', 'text', SSN)]);
    await run();
    const directory = await mkdtemp(join(tmpdir(), 'db-auto-doc-advisor-'));
    try {
      const stateFile = join(directory, 'state.json');
      await new StateManager(stateFile).Save(state);
      await Export.run(['--state-file', stateFile, '--format', 'pii-compliance-report', '--format', 'mj-security-metadata']);
      for (const file of files()) {
        const output = await readFile(join(directory, file.FileName), 'utf8');
        expect(output).toBe(file.Content);
        expect(output).not.toContain(SSN);
        expect(output).not.toContain(EMAIL);
      }
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps weaker findings in both reports and groups high-confidence fields into a reviewable MJ patch', async () => {
    const { state, query, run, files } = await fixture(
      [column('WorkEmail'), column('Credit_Card'), column('Notes'), column('SSN'), column('Nothing')],
      { MinHitRate: 0.5, MinConfidence: 0.8 }
    );
    query.mockResolvedValueOnce(sample(EMAIL, EMAIL, EMAIL, EMAIL, 'other'))
      .mockResolvedValueOnce(sample(CARD))
      .mockResolvedValueOnce(sample(SSN, 'other'))
      .mockResolvedValueOnce(sample(SSN, 'other', 'other'))
      .mockResolvedValueOnce(sample('other'));
    await run();
    const [md, json, patch] = files();
    expect(md.FileName).toBe('pii-compliance-report.md');
    expect(md.Content).toContain('| dbo | People | Notes | US_SSN | HIPAA, GDPR | 1 | 2 | 0.500 | 0.75 | 0.375 | Review |');
    expect(json.FileName).toBe('pii-compliance-report.json');
    expect(JSON.parse(json.Content)).toEqual(GetPIISecurityAdvisorData(state));
    expect(GetPIISecurityAdvisorData(state)?.Findings).toMatchObject([
      { ColumnName: 'WorkEmail', HitRate: 0.8, NamePrior: 1, Confidence: 0.8, ComplianceTags: ['HIPAA', 'GDPR'] },
      { ColumnName: 'Credit_Card', NamePrior: 1, ComplianceTags: ['PCI_DSS', 'GDPR'] },
      { ColumnName: 'Notes', NamePrior: 0.75, Confidence: 0.375 }
    ]);
    expect(patch.FileName).toBe('.mj-security-metadata.json');
    expect(JSON.parse(patch.Content)).toMatchObject([{
      primaryKey: { ID: '@lookup:MJ: Entities.SchemaName=dbo&BaseTable=People' },
      fields: { EnableFieldLevelSecurity: true },
      relatedEntities: { 'MJ: Entity Fields': ['WorkEmail', 'Credit_Card'].map(expectedFieldPatch) }
    }]);
    expect(patch.Content).not.toContain('"sync"');
  });

  it('retains keys, MJ security fields and ambiguous lookups for manual review, escaping Markdown cells', async () => {
    const { state, run, files } = await fixture([
      { ...column('Email'), isPrimaryKey: true }, { ...column('EmailID'), isForeignKey: true },
      column('Email&Alias'), column('Email?|<tag>')
    ]);
    state.schemas.push({ name: '__mj', tables: [table('User', [column('Email')])], descriptionIterations: [] });
    await run();
    expect(GetPIISecurityAdvisorData(state)?.Findings).toHaveLength(5);
    expect(files()[0].Content).toContain('Email?\\|&lt;tag&gt;');
    expect(JSON.parse(files()[2].Content)).toEqual([]);
  });
});

function expectedFieldPatch(name: string) {
  return {
    primaryKey: { ID: '@lookup:MJ: Entity Fields.EntityID=@parent:ID&Name=' + name },
    fields: {
      Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false,
      EncryptionKeyID: '@lookup:MJ: Encryption Keys.Name=Base Encryption Key'
    },
    relatedEntities: {
      'MJ: Entity Field Permissions': ['System', 'UI', 'Developer', 'Integration'].map(role => {
        const value = role === 'System' ? 'Allow' : 'No Access';
        return {
          fields: {
            EntityFieldID: '@parent:ID', RoleID: '@lookup:MJ: Roles.Name=' + role,
            ReadAccess: value, UpdateAccess: value, CreateAccess: value
          },
          primaryKey: { ID: '@lookup:MJ: Entity Field Permissions.EntityFieldID=@parent:ID&RoleID=@lookup:MJ: Roles.Name=' + role + '?create' }
        };
      })
    }
  };
}
