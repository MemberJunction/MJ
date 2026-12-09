import { describe, it, expect } from 'vitest';
import {
    AdditionalSchemaInfoGenerator,
    type ProposedIndexEntry,
} from '../generators/AdditionalSchemaInfoGenerator.js';
import { INDEX_ADVISOR_PLUGIN_NAME } from '../plugins/index-advisor/IndexAdvisorPlugin.js';
import { IndexMigrationGenerator } from '../plugins/index-advisor/IndexMigrationGenerator.js';
import type { DatabaseDocumentation } from '../types/state.js';

function makeStateWithProposal(provider?: 'sqlserver' | 'postgresql', columns: string[] = ['CustomerID']): DatabaseDocumentation {
    return {
        version: '1.0',
        database: { name: 'SalesDB', server: 'localhost', analyzedAt: '2026-12-03T00:00:00Z', provider },
        schemas: [
            {
                name: 'dbo',
                tables: [
                    {
                        name: 'Orders',
                        rowCount: 50000,
                        columns: [
                            { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false },
                            { name: 'CustomerID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true },
                            { name: 'OrderDate', dataType: 'datetime', isNullable: false, isPrimaryKey: false, isForeignKey: false },
                        ],
                        dependsOn: [],
                        dependents: [],
                        descriptionIterations: [],
                    },
                ],
                descriptionIterations: [],
            },
        ],
        phases: { descriptionGeneration: [] },
        plugins: {
            [INDEX_ADVISOR_PLUGIN_NAME]: {
                PluginName: INDEX_ADVISOR_PLUGIN_NAME,
                Version: '1.0.0',
                Data: {
                    AnalyzedAt: '2026-12-03T00:00:00Z',
                    Options: {
                        MinRowCount: 1000,
                        IncludeDiscoveredFKs: true,
                        KeyMinConfidence: 90,
                        LLMReview: false,
                        MaxLLMTables: 40,
                        Concurrently: true,
                    },
                    Existing: [],
                    Proposed: [
                        {
                            SchemaName: 'dbo',
                            TableName: 'Orders',
                            Columns: columns,
                            IncludeColumns: ['OrderDate'],
                            Source: 'FKCoverage',
                            Reason: 'Unindexed FK on 50,000-row table',
                            Priority: 80,
                            Evidence: { RowCount: 50000 },
                        },
                    ],
                    Redundant: [],
                    SkippedSchemas: [],
                },
            },
        },
    } as unknown as DatabaseDocumentation;
}

function proposedNames(json: string): string[] {
    const parsed = JSON.parse(json) as Record<string, Array<{ TableName: string; ProposedIndexes?: ProposedIndexEntry[] }>>;
    return (parsed.dbo[0].ProposedIndexes ?? []).map((p) => p.Name);
}

describe('#7118 AdditionalSchemaInfoGenerator ProposedIndexes handoff', () => {
    it('emits IndexAdvisor proposals under ProposedIndexes in additionalSchemaInfo.json even when table has no soft PK/FKs', () => {
        const gen = new AdditionalSchemaInfoGenerator();
        const json = gen.Generate(makeStateWithProposal());
        const parsed = JSON.parse(json) as Record<string, Array<{ TableName: string; ProposedIndexes?: ProposedIndexEntry[] }>>;

        expect(parsed.dbo).toHaveLength(1);
        expect(parsed.dbo[0].TableName).toBe('Orders');
        expect(parsed.dbo[0].ProposedIndexes).toEqual([
            {
                Name: 'IX_Orders_CustomerID',
                Columns: ['CustomerID'],
                IncludeColumns: ['OrderDate'],
                Reason: 'Unindexed FK on 50,000-row table',
            },
        ]);
    });

    it('names a PostgreSQL proposal exactly as the index migration creates it (hash suffix)', () => {
        const names = proposedNames(new AdditionalSchemaInfoGenerator().Generate(makeStateWithProposal('postgresql')));

        expect(names).toEqual([IndexMigrationGenerator.IndexName({ TableName: 'Orders', Columns: ['CustomerID'] }, 'postgresql')]);
        expect(names[0]).toMatch(/^IX_Orders_CustomerID_[0-9a-f]{8}$/);
    });

    it('lets an explicit Provider override the analyzed platform', () => {
        const names = proposedNames(new AdditionalSchemaInfoGenerator().Generate(makeStateWithProposal('sqlserver'), { Provider: 'postgresql' }));

        expect(names).toEqual([IndexMigrationGenerator.IndexName({ TableName: 'Orders', Columns: ['CustomerID'] }, 'postgresql')]);
    });

    it('shortens an over-long name the same way the index migration does', () => {
        const columns = ['Col'.repeat(60)];
        const names = proposedNames(new AdditionalSchemaInfoGenerator().Generate(makeStateWithProposal('sqlserver', columns)));

        expect(names).toEqual([IndexMigrationGenerator.IndexName({ TableName: 'Orders', Columns: columns }, 'sqlserver')]);
        expect(names[0].length).toBeLessThanOrEqual(128);
    });
});
