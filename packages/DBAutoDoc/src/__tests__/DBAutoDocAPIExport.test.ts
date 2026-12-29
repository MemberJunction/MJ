import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { DBAutoDocAPI } from '../api/DBAutoDocAPI.js';
import type { DatabaseDocumentation } from '../types/state.js';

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

describe('DBAutoDocAPI.Export (SQL dialect propagation)', () => {
  let tempDir: string;
  let outputDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dbautodoc-api-export-7094-'));
    outputDir = path.join(tempDir, 'out');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  async function writeStateFile(state: DatabaseDocumentation): Promise<string> {
    const statePath = path.join(tempDir, 'state.json');
    await fs.writeFile(statePath, JSON.stringify(state, null, 2), 'utf-8');
    return statePath;
  }

  it('emits PostgreSQL COMMENT ON SQL when state.database.provider is postgresql', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));
    const api = new DBAutoDocAPI();

    const result = await api.Export(statePath, {
      outputDir,
      sql: true,
      markdown: false
    });

    expect(result.success).toBe(true);
    expect(result.sqlFile).toBeDefined();
    const sql = await fs.readFile(result.sqlFile!, 'utf-8');
    expect(sql).toContain(`COMMENT ON SCHEMA "public" IS 'Primary application schema';`);
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."id" IS 'Primary key identifier';`);
    expect(sql).toContain(`COMMENT ON COLUMN "public"."users"."email" IS 'User email address';`);
    expect(sql).not.toContain('sp_addextendedproperty');
    expect(sql).not.toContain('sp_dropextendedproperty');
    expect(sql.split('\n')).not.toContain('GO');
  });

  it('lets an explicit provider option emit PostgreSQL COMMENT ON SQL for legacy state files without state.database.provider', async () => {
    const statePath = await writeStateFile(createExportState());
    const api = new DBAutoDocAPI();

    const result = await api.Export(statePath, {
      outputDir,
      sql: true,
      markdown: false,
      provider: 'postgresql'
    });

    expect(result.success).toBe(true);
    expect(result.sqlFile).toBeDefined();
    const sql = await fs.readFile(result.sqlFile!, 'utf-8');
    expect(sql).toContain(`COMMENT ON TABLE "public"."users" IS 'Application user accounts';`);
    expect(sql).not.toContain('sp_addextendedproperty');
  });

  it('lets an explicit sqlserver provider option override state.database.provider postgresql', async () => {
    const statePath = await writeStateFile(createExportState('postgresql'));
    const api = new DBAutoDocAPI();

    const result = await api.Export(statePath, {
      outputDir,
      sql: true,
      markdown: false,
      provider: 'sqlserver'
    });

    expect(result.success).toBe(true);
    expect(result.sqlFile).toBeDefined();
    const sql = await fs.readFile(result.sqlFile!, 'utf-8');
    expect(sql).toContain('sp_addextendedproperty');
    expect(sql).not.toContain('COMMENT ON');
  });

  it('defaults to SQL Server extended properties when state.database.provider is omitted', async () => {
    const statePath = await writeStateFile(createExportState());
    const api = new DBAutoDocAPI();

    const result = await api.Export(statePath, {
      outputDir,
      sql: true,
      markdown: false
    });

    expect(result.success).toBe(true);
    expect(result.sqlFile).toBeDefined();
    const sql = await fs.readFile(result.sqlFile!, 'utf-8');
    expect(sql).toContain('sp_addextendedproperty');
    expect(sql).not.toContain('COMMENT ON');
  });
});
