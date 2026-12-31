/**
 * Performance benchmarks for GraphQL DoS analysis (depth, alias, diamond-fragment
 * complexity, batch size, and payload bytes) ensuring O(V+E) bounded analysis
 * even under hostile bombs.
 *
 * Run:
 *   cd packages/MJServer
 *   npx vitest bench --run src/__tests__/graphqlDosCeilings.bench.ts
 */
import { bench, describe } from 'vitest';
import { parse } from 'graphql';
import {
    MeasureDocumentDepth,
    CountDocumentAliases,
    EstimateDocumentComplexity,
    MeasurePayloadByteSize,
} from '../apolloServer/graphqlDosTelemetryPlugin';

function buildDeepQuery(depth: number): string {
    return `query Deep { ${'a { '.repeat(depth)}id${' }'.repeat(depth)} }`;
}

function buildAliasBomb(aliasCount: number): string {
    const aliases = Array.from({ length: aliasCount }, (_, i) => `a${i}: CurrentUser { ID }`).join(' ');
    return `query AliasBomb { ${aliases} }`;
}

function buildDiamondFragmentBomb(levels: number): string {
    const frags: string[] = [];
    for (let i = 0; i < levels; i++) {
        frags.push(`fragment F${i} on User { ...F${i + 1} ...F${i + 1} }`);
    }
    frags.push(`fragment F${levels} on User { ID Name Email }`);
    return `query Diamond { CurrentUser { ...F0 } }\n${frags.join('\n')}`;
}

const normalDoc = parse('query Normal { CurrentUser { ID Name Email Roles { Role } } }');
const deepDoc = parse(buildDeepQuery(30));
const aliasDoc = parse(buildAliasBomb(200));
const diamondDoc = parse(buildDiamondFragmentBomb(24));
const largePayload = { query: buildAliasBomb(200), variables: { filter: 'x'.repeat(256 * 1024) } };

describe('GraphQL DoS Telemetry Analysis Benchmarks', () => {
    bench('Analyze normal query (depth + alias + complexity)', () => {
        MeasureDocumentDepth(normalDoc);
        CountDocumentAliases(normalDoc);
        EstimateDocumentComplexity(normalDoc);
    });

    bench('Analyze depth-30 bomb', () => {
        MeasureDocumentDepth(deepDoc);
        EstimateDocumentComplexity(deepDoc);
    });

    bench('Analyze 200-alias bomb', () => {
        CountDocumentAliases(aliasDoc);
        EstimateDocumentComplexity(aliasDoc);
    });

    bench('Analyze 24-level diamond fragment bomb (memoized O(V+E))', () => {
        MeasureDocumentDepth(diamondDoc);
        EstimateDocumentComplexity(diamondDoc);
    });

    bench('Measure 256 KB payload byte size', () => {
        MeasurePayloadByteSize(largePayload.query, largePayload.variables);
    });
});
