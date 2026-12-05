import { describe, it, expect } from 'vitest';
import {
    AdditionalSchemaInfoGenerator,
    BuildProposedIndexName,
    type ProposedIndexEntry,
} from '../generators/AdditionalSchemaInfoGenerator.js';
import { INDEX_ADVISOR_PLUGIN_NAME } from '../plugins/index-advisor/IndexAdvisorPlugin.js';
import type { DatabaseDocumentation } from '../types/state.js';

function makeStateWithProposal(): DatabaseDocumentation {
    return {
        version: '1.0',
        database: { name: 'SalesDB', server: 'localhost', analyzedAt: '2026-12-03T00:00:00Z' },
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
                            Columns: ['CustomerID'],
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

describe('#7118 AdditionalSchemaInfoGenerator ProposedIndexes handoff', () => {
    it('emits IndexAdvisor proposals under ProposedIndexes in additionalSchemaInfo.json even when table has no soft PK/FKs', () => {
        const gen = new AdditionalSchemaInfoGenerator();
        const json = gen.Generate(makeStateWithProposal());
        const parsed = JSON.parse(json) as Record<string, Array<{ TableName: string; ProposedIndexes?: ProposedIndexEntry[] }>>;

        expect(parsed.dbo).toHaveLength(1);
        expect(parsed.dbo[0].TableName).toBe('Orders');
        expect(parsed.dbo[0].ProposedIndexes).toEqual([
            {
                Name: BuildProposedIndexName('Orders', ['CustomerID']),
                Columns: ['CustomerID'],
                IncludeColumns: ['OrderDate'],
                Reason: 'Unindexed FK on 50,000-row table',
            },
        ]);
    });

    it('truncates overly long generated proposed index names to 128 characters', () => {
        const name = BuildProposedIndexName('VeryLongTableName', ['Col'.repeat(60)]);
        expect(name.length).toBeLessThanOrEqual(128);
        expect(name.startsWith('IX_VeryLongTableName_')).toBe(true);
    });
});
