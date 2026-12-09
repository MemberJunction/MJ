import { describe, it, expect } from 'vitest';
import { AnalysisEngine } from '../core/AnalysisEngine';
import { AdditionalSchemaInfoGenerator } from '../generators/AdditionalSchemaInfoGenerator';
import type { PromptEngine } from '../prompts/PromptEngine';
import type { StateManager } from '../state/StateManager';
import type { IterationTracker } from '../state/IterationTracker';
import type { DBAutoDocConfig } from '../types/config';
import type { FKCandidate, RelationshipDiscoveryPhase } from '../types/discovery';
import type { AnalysisRun, ColumnDefinition, DatabaseDocumentation, TableDefinition } from '../types/state';

// ─── fixtures ────────────────────────────────────────────────────────────────

function col(name: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition {
  return { name, dataType: 'int', isNullable: true, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [], ...extra };
}

function table(name: string, columns: ColumnDefinition[] = []): TableDefinition {
  const id = col('Id', { isPrimaryKey: true, isNullable: false });
  return { name, rowCount: 100, dependsOn: [], dependents: [], columns: [id, ...columns], descriptionIterations: [] };
}

function state(tables: TableDefinition[], foreignKeys: FKCandidate[]): DatabaseDocumentation {
  return {
    version: '1',
    summary: {
      createdAt: '',
      lastModified: '',
      totalIterations: 0,
      totalPromptsRun: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      estimatedCost: 0,
      totalSchemas: 1,
      totalTables: tables.length,
      totalColumns: 0,
    },
    database: { name: 'db', server: 'stub', analyzedAt: '', provider: 'sqlserver' },
    phases: {
      descriptionGeneration: [],
      keyDetection: { discovered: { primaryKeys: [], foreignKeys } } as unknown as RelationshipDiscoveryPhase,
    },
    schemas: [{ name: 'dbo', tables, descriptionIterations: [] }],
  };
}

function candidate(sourceTable: string, sourceColumn: string, targetTable: string): FKCandidate {
  return {
    schemaName: 'dbo',
    sourceTable,
    sourceColumn,
    targetSchema: 'dbo',
    targetTable,
    targetColumn: 'Id',
    confidence: 80,
    status: 'candidate',
  } as FKCandidate;
}

/** Wire a discovered key into the state the way DiscoveryEngine.ApplyDiscoveriesToState does. */
function applyDiscovered(s: DatabaseDocumentation, fk: FKCandidate): void {
  const tables = s.schemas[0].tables;
  const source = tables.find((t) => t.name === fk.sourceTable)!;
  const target = tables.find((t) => t.name === fk.targetTable)!;
  const column = source.columns.find((c) => c.name === fk.sourceColumn)!;
  column.isForeignKey = true;
  column.foreignKeyReferences = { schema: fk.targetSchema, table: fk.targetTable, column: fk.targetColumn, referencedColumn: fk.targetColumn };
  source.dependsOn.push({ schema: fk.targetSchema, table: fk.targetTable, column: fk.sourceColumn, referencedColumn: fk.targetColumn });
  target.dependents.push({ schema: 'dbo', table: fk.sourceTable, column: fk.sourceColumn, referencedColumn: fk.targetColumn });
}

/** An engine whose per-table pruning pass removes the proposals at `removeIndexes` (1-based); the holistic pass fails, so those proposals apply as-is. */
function pruningEngine(removeIndexes: number[]): AnalysisEngine {
  const config = {
    ai: { provider: 'x', model: 'm', apiKey: 'k', temperature: 0, maxTokens: 100, modelOverrides: { fkPruning: { model: 'm' } } },
    analysis: {
      convergence: { maxIterations: 1, stabilityWindow: 1, confidenceThreshold: 0.9 },
      backpropagation: { enabled: false, maxDepth: 1 },
      sanityChecks: {},
    },
  } as unknown as DBAutoDocConfig;
  const prompts = {
    setGuardrailCheck: () => {},
    executePrompt: async (name: string) =>
      name === 'fk-pruning-table'
        ? { success: true, result: removeIndexes.map((index) => ({ action: 'remove', index, reasoning: 'test' })) }
        : { success: false, errorMessage: 'holistic pass disabled in test' },
  } as unknown as PromptEngine;
  const stateManager = {
    findTable: (s: DatabaseDocumentation, schema: string, name: string) =>
      s.schemas.find((x) => x.name === schema)?.tables.find((t) => t.name === name) ?? null,
    updateSummary: () => {},
    save: async () => {},
  } as unknown as StateManager;
  return new AnalysisEngine(config, prompts, stateManager, {} as IterationTracker);
}

// ─── tests ───────────────────────────────────────────────────────────────────

describe('FK pruning cleanup', () => {
  it('removes a pruned key from dependsOn, dependents and the column flags', async () => {
    const orders = table('Orders', [col('CustomerId')]);
    const customers = table('Customers');
    const fk = candidate('Orders', 'CustomerId', 'Customers');
    const s = state([orders, customers], [fk]);
    applyDiscovered(s, fk);

    await pruningEngine([1]).PruneForeignKeys(s, {} as AnalysisRun);

    expect(fk.status).toBe('rejected');
    expect(orders.dependsOn).toHaveLength(0);
    expect(customers.dependents).toHaveLength(0);
    const column = orders.columns.find((c) => c.name === 'CustomerId')!;
    expect(column.isForeignKey).toBe(false);
    expect(column.foreignKeyReferences).toBeUndefined();
  });

  it('points the column at the key that survived when another key on the same column is pruned', async () => {
    const orders = table('Orders', [col('RefId')]);
    const a = table('A');
    const b = table('B');
    const toB = candidate('Orders', 'RefId', 'B');
    const toA = candidate('Orders', 'RefId', 'A');
    const s = state([orders, a, b], [toB, toA]);
    applyDiscovered(s, toB);
    applyDiscovered(s, toA); // applied last, so the column reference names A

    await pruningEngine([2]).PruneForeignKeys(s, {} as AnalysisRun);

    expect(toA.status).toBe('rejected');
    const column = orders.columns.find((c) => c.name === 'RefId')!;
    expect(column.isForeignKey).toBe(true);
    expect(column.foreignKeyReferences).toEqual({ schema: 'dbo', table: 'B', column: 'Id', referencedColumn: 'Id' });
    const emitted = new AdditionalSchemaInfoGenerator().generate(s);
    expect(emitted).not.toMatch(/"RelatedTable":\s*"A"/);
    expect(emitted).toMatch(/"RelatedTable":\s*"B"/);
  });

  it('leaves a declared constraint on the column untouched when a duplicate discovered key is pruned', async () => {
    const orders = table('Orders', [col('CustomerId')]);
    const customers = table('Customers');
    const declared = { schema: 'dbo', table: 'Customers', column: 'Id', referencedColumn: 'Id', constraintName: 'FK_Orders_Customers' };
    const column = orders.columns.find((c) => c.name === 'CustomerId')!;
    column.isForeignKey = true;
    column.foreignKeyReferences = declared;
    orders.dependsOn.push({ ...declared, column: 'CustomerId' });
    const fk = candidate('Orders', 'CustomerId', 'Customers');
    const s = state([orders, customers], [fk]);

    await pruningEngine([1]).PruneForeignKeys(s, {} as AnalysisRun);

    expect(fk.status).toBe('rejected');
    expect(orders.dependsOn).toHaveLength(1);
    expect(column.isForeignKey).toBe(true);
    expect(column.foreignKeyReferences).toEqual(declared);
  });
});
