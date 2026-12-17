import { describe, it, expect, vi } from 'vitest';
import { MergeIncrementalState } from '../incremental/IncrementalStateMerger.js';
import { DiffSchemas } from '../incremental/SchemaDiffer.js';
import { AnalysisOrchestrator } from '../core/AnalysisOrchestrator.js';
import { SampleQueryGenerator } from '../generators/SampleQueryGenerator.js';
import { PromptEngine } from '../prompts/PromptEngine.js';
import { StateManager } from '../state/StateManager.js';
import { PostgreSQLDriver } from '../drivers/PostgreSQLDriver.js';
import { DatabaseDocumentation, SchemaDefinition, TableDefinition } from '../types/state.js';
import { SampleQuery } from '../types/sample-queries.js';
import { SampleQueryGenerationConfig } from '../types/config.js';

function makeTable(name: string, colNames: string[]): TableDefinition {
  return {
    name,
    rowCount: 100,
    dependencyLevel: 0,
    dependsOn: [],
    dependents: [],
    columns: colNames.map((c, idx) => ({
      name: c,
      dataType: idx === 0 ? 'int' : 'nvarchar(100)',
      isNullable: idx > 0,
      isPrimaryKey: idx === 0,
      isForeignKey: false,
      descriptionIterations: [],
    })),
    description: `Table ${name}`,
    descriptionIterations: [],
  };
}

function makeQuery(
  id: string,
  primary: Array<{ schema: string; table: string }>,
  related: Array<{ schema: string; table: string }> = [],
): SampleQuery {
  return {
    id,
    name: `Query ${id}`,
    description: `Desc ${id}`,
    businessPurpose: 'Reporting',
    schema: primary[0]?.schema ?? 'Production',
    primaryEntities: primary,
    relatedEntities: related,
    sqlQuery: 'SELECT 1',
    queryType: 'operational',
    queryPattern: 'filtering',
    complexity: 'simple',
    parameters: [],
    sampleResultColumns: [],
    filteringRules: [],
    aggregationRules: [],
    joinRules: [],
    validated: true,
    confidence: 0.9,
    generatedAt: '2026-12-01T00:00:00.000Z',
    modelUsed: 'test-model',
  };
}

function makeBaseState(schemas: SchemaDefinition[], queries: SampleQuery[]): DatabaseDocumentation {
  return {
    version: '1.0.0',
    summary: {
      createdAt: '2026-12-01T00:00:00.000Z',
      lastModified: '2026-12-01T00:00:00.000Z',
      totalIterations: 1,
      totalPromptsExecuted: 1,
      totalTokensUsed: 100,
      estimatedCost: 0.01,
      totalSchemas: schemas.length,
      totalTables: schemas.reduce((acc, s) => acc + s.tables.length, 0),
      totalColumns: schemas.reduce((acc, s) => acc + s.tables.reduce((a, t) => a + t.columns.length, 0), 0),
    },
    database: {
      name: 'AdventureWorks',
      server: 'localhost',
      analyzedAt: '2026-12-01T00:00:00.000Z',
    },
    phases: {
      descriptionGeneration: [],
      dataQuality: {
        Status: 'completed',
        StartedAt: '2026-12-01T00:00:00.000Z',
        CompletedAt: '2026-12-01T00:01:00.000Z',
        ProbesEnabled: true,
        TotalTables: 2,
        TablesProbed: 2,
        TablesSkipped: 0,
        TablesFailed: 0,
        RelationshipsProbed: 2,
        RelationshipsFailed: 0,
        ProbeDurationMs: 50,
        TableProbes: {
          'Production.ProductSubcategory': {
            ProbedAt: '2026-12-01T00:00:10.000Z',
            Outcome: 'ok',
            RowCount: 37,
            Measures: ['NonNull'],
            Columns: { Name: { NonNullRows: 37 } },
            DurationMs: 12,
          },
          'Sales.SalesOrderHeader': {
            ProbedAt: '2026-12-01T00:00:15.000Z',
            Outcome: 'ok',
            RowCount: 1000,
            Measures: ['NonNull'],
            Columns: { OrderDate: { NonNullRows: 1000 } },
            DurationMs: 20,
          },
        },
        RelationshipProbes: {
          'Production.ProductSubcategory(ProductSubcategoryID)->Production.ProductSubcategory(ProductSubcategoryID)': {
            ProbedAt: '2026-12-01T00:00:20.000Z',
            Child: { Schema: 'Production', Table: 'ProductSubcategory', Columns: ['ProductSubcategoryID'] },
            Parent: { Schema: 'Production', Table: 'ProductSubcategory', Columns: ['ProductSubcategoryID'] },
            Origin: 'Discovered',
            Outcome: 'ok',
            CheckedRows: 37,
            OrphanRows: 0,
            DurationMs: 5,
          },
          'Sales.SalesOrderHeader(SubcatID)->Production.ProductSubcategory(ProductSubcategoryID)': {
            ProbedAt: '2026-12-01T00:00:25.000Z',
            Child: { Schema: 'Sales', Table: 'SalesOrderHeader', Columns: ['SubcatID'] },
            Parent: { Schema: 'Production', Table: 'ProductSubcategory', Columns: ['ProductSubcategoryID'] },
            Origin: 'Discovered',
            Outcome: 'ok',
            CheckedRows: 1000,
            OrphanRows: 0,
            DurationMs: 8,
          },
        },
      },
    },
    schemas,
    sampleQueries: {
      generatedAt: '2026-12-01T00:00:00.000Z',
      status: 'completed',
      queries,
      summary: {
        totalQueriesGenerated: queries.length,
        queriesValidated: queries.length,
        queriesFailed: 0,
        queriesFixed: 0,
        queriesRefined: 0,
        tokensUsed: 100,
        estimatedCost: 0.01,
        executionTimeMs: 10,
      },
      modelUsed: 'test-model',
    },
  };
}

describe('PR #6685 review follow-up fixes (Red-first)', () => {
  it('Item 1: retains unchanged-table sample queries even when relatedEntities lists a non-existent table not in old or new schema', () => {
    const prevSchemas: SchemaDefinition[] = [
      { name: 'Production', tables: [makeTable('ProductSubcategory', ['ProductSubcategoryID', 'Name'])], descriptionIterations: [] },
      { name: 'Sales', tables: [makeTable('SalesOrderHeader', ['SalesOrderID', 'OrderDate'])], descriptionIterations: [] },
    ];
    const liveSchemas: SchemaDefinition[] = [
      { name: 'Production', tables: [makeTable('ProductSubcategory', ['ProductSubcategoryID', 'Name'])], descriptionIterations: [] },
      { name: 'Sales', tables: [makeTable('SalesOrderHeader', ['SalesOrderID', 'OrderDate', 'TerritoryID'])], descriptionIterations: [] },
    ];

    const subcatQueryWithPhantomRelated = makeQuery(
      'subcat-summary',
      [{ schema: 'Production', table: 'ProductSubcategory' }],
      [{ schema: 'Production', table: 'ProductCategory' }], // not in old or new schema
    );
    const modifiedTableQuery = makeQuery(
      'soh-summary',
      [{ schema: 'Sales', table: 'SalesOrderHeader' }],
    );

    const prevState = makeBaseState(prevSchemas, [subcatQueryWithPhantomRelated, modifiedTableQuery]);
    const diff = DiffSchemas(prevState, liveSchemas);
    const { State } = MergeIncrementalState(prevState, liveSchemas, diff, { BaseStateFile: 'state.json' });

    const keptIds = (State.sampleQueries?.queries ?? []).map((q) => q.id);
    expect(keptIds).toContain('subcat-summary');
    expect(keptIds).not.toContain('soh-summary');
  });

  it('Item 2: keeps both retained and newly generated queries by re-id-ing colliding new query ids', async () => {
    const retained = [
      makeQuery('top-products-by-sales-volume-and-revenue', [{ schema: 'Production', table: 'ProductSubcategory' }]),
    ];
    const generated = [
      makeQuery('top-products-by-sales-volume-and-revenue', [{ schema: 'Sales', table: 'SalesOrderDetail' }]),
    ];

    const merged = AnalysisOrchestrator.MergeSampleQueries(retained, generated);
    expect(merged).toHaveLength(2);
    expect(merged[0].id).toBe('top-products-by-sales-volume-and-revenue');
    expect(merged[1].id).not.toBe('top-products-by-sales-volume-and-revenue');
    expect(merged[1].primaryEntities[0].table).toBe('SalesOrderDetail');
  });

  it('Item 3: SampleQueryGenerator handles wire-format camelCase relatedQueryIds (and omitted relatedQueryIds) returned by query-planning.md', async () => {
    const schema: SchemaDefinition = {
      name: 'public',
      tables: [makeTable('users', ['id', 'email'])],
      descriptionIterations: [],
    };
    const state = makeBaseState([schema], []);
    state.sampleQueries = undefined;
    const driver = new PostgreSQLDriver({
      provider: 'postgresql',
      host: 'localhost',
      database: 'testdb',
      user: 'tester',
      password: 'secret',
    });
    vi.spyOn(driver, 'executeQuery').mockResolvedValue({ success: true, data: [{ id: 1 }] });

    const promptEngine = new PromptEngine({ provider: 'gemini', model: 'test-model', apiKey: 'test-key' }, '');
    vi.spyOn(promptEngine, 'executePrompt').mockImplementation(async (promptName: string) => {
      if (promptName === 'query-planning') {
        // Exact wire format specified by prompts/query-planning.md (camelCase relatedQueryIds, plus one omitting it)
        return {
          success: true,
          tokensUsed: 10,
          result: {
            queries: [
              {
                id: 'active-users',
                name: 'Active Users',
                description: 'List active users',
                businessPurpose: 'Ops',
                queryType: 'operational',
                queryPattern: 'filtering',
                complexity: 'simple',
                primaryEntities: [{ schema: 'public', table: 'users' }],
                relatedEntities: [],
                relatedQueryIds: ['user-count'],
                confidence: 0.9,
              },
              {
                id: 'user-count',
                name: 'User Count',
                description: 'Count users',
                businessPurpose: 'KPI',
                queryType: 'kpi',
                queryPattern: 'aggregation',
                complexity: 'simple',
                primaryEntities: [{ schema: 'public', table: 'users' }],
                relatedEntities: [],
                // relatedQueryIds intentionally omitted to guard against undefined
                confidence: 0.9,
              },
            ],
          },
        };
      }
      return {
        success: true,
        tokensUsed: 10,
        result: {
          sqlQuery: 'SELECT id FROM public.users;',
          parameters: [],
          sampleResultColumns: [],
          filteringRules: [],
          aggregationRules: [],
          joinRules: [],
        },
      };
    });

    const stateManager = new StateManager('/tmp/sample-query-related-ids-test.json');
    vi.spyOn(stateManager, 'load').mockImplementation(async () => structuredClone(state));
    vi.spyOn(stateManager, 'save').mockResolvedValue(undefined);

    const config: SampleQueryGenerationConfig = {
      enabled: true,
      queriesPerTable: 2,
      maxExecutionTime: 5000,
      includeMultiQueryPatterns: false,
      validateAlignment: false,
      tokenBudget: 0,
      maxTables: 1,
      enableQueryFix: false,
      enableQueryRefinement: false,
    };

    const generator = new SampleQueryGenerator(config, promptEngine, driver, 'test-model', stateManager);
    const result = await generator.generateQueries([schema]);

    expect(result.Success).toBe(true);
    expect(result.Queries).toHaveLength(2);
    expect(result.Queries.map((q) => q.id)).toEqual(['active-users', 'user-count']);
  });

  it('Item 4: MergeIncrementalState carries forward baseline dataQuality probes only for unchanged tables and unchanged-endpoint relationships', () => {
    const prevSchemas: SchemaDefinition[] = [
      { name: 'Production', tables: [makeTable('ProductSubcategory', ['ProductSubcategoryID', 'Name'])], descriptionIterations: [] },
      { name: 'Sales', tables: [makeTable('SalesOrderHeader', ['SalesOrderID', 'OrderDate'])], descriptionIterations: [] },
    ];
    const liveSchemas: SchemaDefinition[] = [
      { name: 'Production', tables: [makeTable('ProductSubcategory', ['ProductSubcategoryID', 'Name'])], descriptionIterations: [] },
      { name: 'Sales', tables: [makeTable('SalesOrderHeader', ['SalesOrderID', 'OrderDate', 'TerritoryID'])], descriptionIterations: [] },
    ];

    const prevState = makeBaseState(prevSchemas, []);
    const diff = DiffSchemas(prevState, liveSchemas);
    const { State } = MergeIncrementalState(prevState, liveSchemas, diff, { BaseStateFile: 'state.json' });

    const dq = State.phases.dataQuality;
    expect(dq).toBeDefined();
    expect(dq?.TableProbes['Production.ProductSubcategory']).toBeDefined();
    expect(dq?.TableProbes['Sales.SalesOrderHeader']).toBeUndefined();
    expect(Object.keys(dq?.RelationshipProbes ?? {})).toEqual([
      'Production.ProductSubcategory(ProductSubcategoryID)->Production.ProductSubcategory(ProductSubcategoryID)',
    ]);
  });
});
