import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { AnalysisOrchestrator } from '../core/AnalysisOrchestrator.js';
import type { DBAutoDocConfig } from '../types/config.js';
import type { SchemaDefinition } from '../types/state.js';

const mockSchemas = vi.hoisted(() => ({ current: [] as SchemaDefinition[] }));

const mockDriver = vi.hoisted(() => ({
  getExistingDescriptions: vi.fn().mockResolvedValue([]),
  GetIndexes: vi.fn().mockResolvedValue([]),
  close: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('../database/Database.js', () => {
  class DatabaseConnection {
    connect = vi.fn().mockResolvedValue(undefined);
    test = vi.fn().mockResolvedValue({ success: true, message: 'ok' });
    getDriver = vi.fn().mockReturnValue(mockDriver);
    close = vi.fn().mockResolvedValue(undefined);
  }

  class Introspector {
    getSchemas = vi.fn(async () => structuredClone(mockSchemas.current));
    LoadIndexes = vi.fn().mockResolvedValue([]);
  }

  class DataSampler {
    analyzeTable = vi.fn().mockResolvedValue(undefined);
    AnalyzeTable = vi.fn().mockResolvedValue(undefined);
  }

  return {
    DatabaseConnection,
    Introspector,
    DataSampler
  };
});

vi.mock('../prompts/PromptEngine.js', () => {
  class PromptEngine {
    initialize = vi.fn().mockResolvedValue(undefined);
    setGuardrailCheck = vi.fn();
    executePrompt = vi.fn();
  }
  return { PromptEngine };
});

function createSampleSchemas(): SchemaDefinition[] {
  return [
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
            }
          ],
          descriptionIterations: [],
          description: 'Application user accounts'
        }
      ],
      descriptionIterations: []
    }
  ];
}

function createConfig(outputDir: string, provider?: DBAutoDocConfig['database']['provider']): DBAutoDocConfig {
  return {
    version: '2.0.0',
    database: {
      ...(provider !== undefined ? { provider } : {}),
      server: 'db.example.internal',
      database: 'AnalyticsDB',
      user: 'tester',
      password: 'secret'
    },
    ai: {
      provider: 'gemini',
      model: 'test-model',
      apiKey: 'test-key',
      temperature: 0.1
    },
    analysis: {
      cardinalityThreshold: 20,
      sampleSize: 10,
      includeStatistics: false,
      includePatternAnalysis: false,
      convergence: { maxIterations: 1, stabilityWindow: 1, confidenceThreshold: 0.85 },
      backpropagation: { enabled: false, maxDepth: 1 },
      sanityChecks: { dependencyLevel: false, schemaLevel: false, crossSchema: false }
    },
    output: {
      stateFile: path.join(outputDir, 'state.json'),
      outputDir,
      sqlFile: path.join(outputDir, 'extended-props.sql'),
      markdownFile: path.join(outputDir, 'summary.md')
    },
    schemas: { exclude: ['sys'] },
    tables: { exclude: [] },
    plugins: [{ Name: 'IndexAdvisor', Enabled: false }]
  };
}

describe('AnalysisOrchestrator.Execute (SQL export dialect)', () => {
  let tempDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockSchemas.current = createSampleSchemas();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbautodoc-orchestrator-7094-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('writes PostgreSQL COMMENT ON SQL to extended-props.sql when config.database.provider is postgresql', async () => {
    const orchestrator = new AnalysisOrchestrator({
      config: createConfig(tempDir, 'postgresql'),
      maxIterations: 0,
      skipSampling: true,
      skipDataQuality: true
    });

    const result = await orchestrator.Execute();

    expect(result.success).toBe(true);
    expect(result.state.database.provider).toBe('postgresql');
    const sql = await fs.readFile(path.join(result.outputFolder, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain(`COMMENT ON SCHEMA "public" IS 'Primary application schema';`);
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."id" IS 'Primary key identifier';`);
    expect(sql).not.toContain('sp_addextendedproperty');
    expect(sql).not.toContain('sp_dropextendedproperty');
    expect(sql.split('\n')).not.toContain('GO');
  });

  it('writes SQL Server extended properties to extended-props.sql when config.database.provider is sqlserver', async () => {
    const orchestrator = new AnalysisOrchestrator({
      config: createConfig(tempDir, 'sqlserver'),
      maxIterations: 0,
      skipSampling: true,
      skipDataQuality: true
    });

    const result = await orchestrator.Execute();

    expect(result.success).toBe(true);
    expect(result.state.database.provider).toBe('sqlserver');
    const sql = await fs.readFile(path.join(result.outputFolder, 'extended-props.sql'), 'utf-8');
    expect(sql).toContain('sp_addextendedproperty');
    expect(sql).not.toContain('COMMENT ON');
  });
});
