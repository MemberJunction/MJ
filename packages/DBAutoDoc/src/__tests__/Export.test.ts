import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import Export from '../commands/export.js';
import { ResolveExportProvider, ResolveSQLGeneratorProvider } from '../utils/provider-resolution.js';
import { ConfigLoader } from '../utils/config-loader.js';
import type { DBAutoDocConfig } from '../types/config.js';
import type { AutoDocConnectionConfig } from '../types/driver.js';
import type { DatabaseDocumentation } from '../types/state.js';

const capturedDbConfigs: AutoDocConnectionConfig[] = [];
const capturedQueries: string[] = [];

vi.mock('../database/Database.js', () => ({
  DatabaseConnection: class MockDatabaseConnection {
    constructor(config: AutoDocConnectionConfig) {
      capturedDbConfigs.push(config);
    }
    public async Connect(): Promise<void> {}
    public async Query(sql: string): Promise<{ success: boolean }> {
      capturedQueries.push(sql);
      return { success: true };
    }
    public async Close(): Promise<void> {}
  }
}));

function createExportState(provider?: DatabaseDocumentation['database']['provider']): DatabaseDocumentation {
  return {
    version: '1.0.0',
    summary: {
      createdAt: '2026-01-01T00:00:00Z',
      lastModified: '2026-01-01T00:00:00Z',
      totalIterations: 1,
      totalPromptsRun: 1,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      estimatedCost: 0,
      totalSchemas: 1,
      totalTables: 1,
      totalColumns: 2
    },
    database: {
      name: 'AnalyticsDB',
      server: 'pg.example.internal',
      analyzedAt: '2026-01-01T00:00:00Z',
      ...(provider !== undefined ? { provider } : {})
    },
    phases: {
      descriptionGeneration: []
    },
    schemas: [
      {
        name: 'public',
        description: 'Primary application schema',
        tables: [
          {
            name: 'users',
            rowCount: 250,
            dependsOn: [],
            dependents: [],
            columns: [
              {
                name: 'id',
                dataType: 'uuid',
                isNullable: false,
                isPrimaryKey: true,
                isForeignKey: false,
                descriptionIterations: [],
                description: 'Primary key identifier'
              },
              {
                name: 'email',
                dataType: 'text',
                isNullable: false,
                isPrimaryKey: false,
                isForeignKey: false,
                descriptionIterations: [],
                description: 'User email address'
              }
            ],
            descriptionIterations: [
              {
                description: 'Application user accounts',
                reasoning: 'Core user table',
                generatedAt: '2026-01-01T00:00:00Z',
                modelUsed: 'test-model',
                confidence: 0.95,
                triggeredBy: 'initial'
              }
            ],
            description: 'Application user accounts'
          }
        ],
        descriptionIterations: []
      }
    ]
  };
}

describe('Export command (--state-file SQL dialect & --apply guard)', () => {
  let tempDir: string;
  let outputDir: string;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    capturedDbConfigs.length = 0;
    capturedQueries.length = 0;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbautodoc-export-7094-'));
    outputDir = path.join(tempDir, 'out');
    logSpy = vi.spyOn(Export.prototype, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    logSpy.mockRestore();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  async function writeStateFile(state: DatabaseDocumentation): Promise<string> {
    const statePath = path.join(tempDir, 'state.json');
    await fs.writeFile(statePath, JSON.stringify(state, null, 2), 'utf-8');
    return statePath;
  }

  it('emits PostgreSQL COMMENT ON SQL when --provider postgresql is passed in --state-file mode', async () => {
    const statePath = await writeStateFile(createExportState());

    await Export.run(['--state-file', statePath, '--output-dir', outputDir, '--provider', 'postgresql', '--sql']);

    const sql = await fs.readFile(path.join(outputDir, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain(`COMMENT ON SCHEMA "public" IS 'Primary application schema';`);
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."id" IS 'Primary key identifier';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."email" IS 'User email address';`);
    expect(sql).not.toContain('sp_addextendedproperty');
    expect(sql).not.toContain('sp_dropextendedproperty');
    expect(sql.split('\n')).not.toContain('GO');
  });

  it('emits PostgreSQL COMMENT ON SQL when state.database.provider is postgresql in --state-file mode', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));

    await Export.run(['--state-file', statePath, '--output-dir', outputDir, '--sql']);

    const sql = await fs.readFile(path.join(outputDir, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain(`COMMENT ON SCHEMA "public" IS 'Primary application schema';`);
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."id" IS 'Primary key identifier';`);
    expect(sql).not.toContain('sp_addextendedproperty');
    expect(sql.split('\n')).not.toContain('GO');
  });

  it('lets explicit --provider postgresql override state.database.provider sqlserver', async () => {
    const statePath = await writeStateFile(createExportState('sqlserver'));

    await Export.run(['--state-file', statePath, '--output-dir', outputDir, '--provider', 'postgresql', '--sql']);

    const sql = await fs.readFile(path.join(outputDir, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).not.toContain('sp_addextendedproperty');
  });

  it('lets explicit --provider sqlserver override state.database.provider postgresql', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));

    await Export.run(['--state-file', statePath, '--output-dir', outputDir, '--provider', 'sqlserver', '--sql']);

    const sql = await fs.readFile(path.join(outputDir, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain('sp_addextendedproperty');
    expect(sql).not.toContain('COMMENT ON');
  });

  it('defaults to SQL Server extended properties when neither --provider nor state.database.provider is set', async () => {
    const statePath = await writeStateFile(createExportState());

    await Export.run(['--state-file', statePath, '--output-dir', outputDir, '--sql']);

    const sql = await fs.readFile(path.join(outputDir, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain('sp_addextendedproperty');
    expect(sql).not.toContain('COMMENT ON');
  });

  it('rejects --apply in --state-file mode with a clear error message instead of crashing or silently succeeding', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));

    await expect(
      Export.run(['--state-file', statePath, '--output-dir', outputDir, '--sql', '--apply'])
    ).rejects.toThrow(/--apply.*config|--state-file.*--apply/i);
  });

  it('uses config.database.provider in config mode when neither --provider nor state.database.provider is set', async () => {
    const statePath = await writeStateFile(createExportState());
    const sqlPath = path.join(outputDir, 'extended-props.sql');
    const mockConfig = {
      version: '1.0.0',
      database: {
        provider: 'postgresql',
        server: 'pg.example.internal',
        database: 'AnalyticsDB',
        user: 'postgres',
        password: 'secret'
      },
      output: {
        stateFile: statePath,
        sqlFile: sqlPath,
        markdownFile: path.join(outputDir, 'summary.md')
      }
    } as DBAutoDocConfig;
    const loadSpy = vi.spyOn(ConfigLoader, 'load').mockResolvedValue(mockConfig);

    try {
      await Export.run(['--sql']);
      const sql = await fs.readFile(sqlPath, 'utf-8');
      expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
      expect(sql).not.toContain('sp_addextendedproperty');
    } finally {
      loadSpy.mockRestore();
    }
  });

  it('passes the resolved provider to DatabaseConnection when --apply is used in config mode', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));
    const sqlPath = path.join(outputDir, 'extended-props.sql');
    const mockConfig = {
      version: '1.0.0',
      database: {
        server: 'pg.example.internal',
        port: 5432,
        database: 'AnalyticsDB',
        user: 'postgres',
        password: 'secret'
      },
      output: {
        stateFile: statePath,
        sqlFile: sqlPath,
        markdownFile: path.join(outputDir, 'summary.md')
      }
    } as DBAutoDocConfig;
    const loadSpy = vi.spyOn(ConfigLoader, 'load').mockResolvedValue(mockConfig);

    try {
      await Export.run(['--sql', '--apply']);
      expect(capturedDbConfigs).toHaveLength(1);
      expect(capturedDbConfigs[0].provider).toBe('postgresql');
      expect(capturedQueries).toHaveLength(1);
      expect(capturedQueries[0]).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    } finally {
      loadSpy.mockRestore();
    }
  });
});

describe('ResolveExportProvider & ResolveSQLGeneratorProvider', () => {
  it('follows flag > state > config > sqlserver precedence', () => {
    expect(ResolveExportProvider('postgresql', 'sqlserver', 'mysql')).toBe('postgresql');
    expect(ResolveExportProvider(undefined, 'postgresql', 'sqlserver')).toBe('postgresql');
    expect(ResolveExportProvider(undefined, undefined, 'postgresql')).toBe('postgresql');
    expect(ResolveExportProvider(undefined, undefined, undefined)).toBe('sqlserver');
  });

  it('falls back to sqlserver for unsupported providers such as oracle', () => {
    expect(ResolveExportProvider(undefined, 'oracle', undefined)).toBe('sqlserver');
    expect(ResolveExportProvider(undefined, undefined, 'oracle')).toBe('sqlserver');
  });

  it('maps ExportProvider to SQLGeneratorProvider', () => {
    expect(ResolveSQLGeneratorProvider('postgresql')).toBe('postgresql');
    expect(ResolveSQLGeneratorProvider('sqlserver')).toBe('sqlserver');
    expect(ResolveSQLGeneratorProvider('mysql')).toBe('sqlserver');
  });
});
