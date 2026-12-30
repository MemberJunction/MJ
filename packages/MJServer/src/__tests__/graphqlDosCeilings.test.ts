import { describe, it, expect } from 'vitest';
import { parse } from 'graphql';
import {
    DEFAULT_DOS_SOFT_ALIAS_LIMIT,
    DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT,
    DEFAULT_DOS_SOFT_DEPTH_LIMIT,
    DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT,
    CountDocumentAliases,
    EstimateDocumentComplexity,
    MeasureDocumentDepth,
    MeasurePayloadByteSize,
    MeasureRequestBatchSize,
} from '../apolloServer/graphqlDosTelemetryPlugin';

const HOSTILE_DEPTH = 30; // Exceeds DEFAULT_DOS_SOFT_DEPTH_LIMIT (12)
const HOSTILE_ALIASES = 150; // Exceeds DEFAULT_DOS_SOFT_ALIAS_LIMIT (25)
const HOSTILE_BATCH_SIZE = 25; // Exceeds DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT (10)
const DIAMOND_LEVELS = 24; // 2^24 naive expansion — must stay O(V+E) under memoization
const MAX_BOMB_ANALYSIS_MS = 100; // Strict CI-safe wall ceiling proving no exponential blow-up

describe('GraphQL DoS Ceiling & Bomb Detection Guards', () => {
    it('flags deep nesting bombs exceeding the depth ceiling in bounded time', () => {
        const query = `query DeepBomb { ${'node { '.repeat(HOSTILE_DEPTH)}id${' }'.repeat(HOSTILE_DEPTH)} }`;
        const doc = parse(query);
        const start = performance.now();
        const depth = MeasureDocumentDepth(doc);
        const elapsedMs = performance.now() - start;

        expect(depth).toBeGreaterThan(DEFAULT_DOS_SOFT_DEPTH_LIMIT);
        expect(depth).toBeGreaterThanOrEqual(HOSTILE_DEPTH);
        expect(elapsedMs).toBeLessThan(MAX_BOMB_ANALYSIS_MS);
    });

    it('flags wide alias bombs exceeding the alias ceiling in bounded time', () => {
        const fields = Array.from({ length: HOSTILE_ALIASES }, (_, i) => `u${i}: CurrentUser { ID }`).join(' ');
        const doc = parse(`query AliasBomb { ${fields} }`);
        const start = performance.now();
        const aliases = CountDocumentAliases(doc);
        const elapsedMs = performance.now() - start;

        expect(aliases).toBe(HOSTILE_ALIASES);
        expect(aliases).toBeGreaterThan(DEFAULT_DOS_SOFT_ALIAS_LIMIT);
        expect(elapsedMs).toBeLessThan(MAX_BOMB_ANALYSIS_MS);
    });

    it('evaluates 24-level diamond fragment bombs in O(V+E) without exponential stall', () => {
        const frags: string[] = [];
        for (let i = 0; i < DIAMOND_LEVELS; i++) {
            frags.push(`fragment F${i} on User { ...F${i + 1} ...F${i + 1} }`);
        }
        frags.push(`fragment F${DIAMOND_LEVELS} on User { ID Name }`);
        const doc = parse(`query Diamond { CurrentUser { ...F0 } }\n${frags.join('\n')}`);

        const start = performance.now();
        const depth = MeasureDocumentDepth(doc);
        const complexity = EstimateDocumentComplexity(doc);
        const elapsedMs = performance.now() - start;

        expect(depth).toBeGreaterThan(0);
        expect(complexity).toBeGreaterThan(0);
        expect(elapsedMs).toBeLessThan(MAX_BOMB_ANALYSIS_MS);
    });

    it('flags oversized GraphQL batches and >1MB payload bombs', () => {
        const batch = Array.from({ length: HOSTILE_BATCH_SIZE }, (_, i) => ({
            query: `query Q${i} { CurrentUser { ID } }`,
        }));
        expect(MeasureRequestBatchSize(batch)).toBe(HOSTILE_BATCH_SIZE);
        expect(MeasureRequestBatchSize(batch)).toBeGreaterThan(DEFAULT_DOS_SOFT_BATCH_SIZE_LIMIT);

        const oversizedPayload = {
            query: 'query Big { CurrentUser { ID } }',
            variables: { blob: 'A'.repeat(DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT + 1024) },
        };
        const bytes = MeasurePayloadByteSize(oversizedPayload.query, oversizedPayload.variables);
        expect(bytes).toBeGreaterThan(DEFAULT_DOS_SOFT_PAYLOAD_BYTES_LIMIT);
    });
});
