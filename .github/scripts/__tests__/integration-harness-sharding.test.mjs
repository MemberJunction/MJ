import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    CHECK_REGISTRY,
    ParseShardSpec,
    ResolveExecutionOrder,
    PartitionIntoShards,
} from '../../../test-harnesses/integration.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');

describe('test-harnesses/integration.mjs — dependency ordering & sharding', () => {
    it('parses valid 1-indexed shard specs and rejects invalid specs', () => {
        expect(ParseShardSpec('1/3')).toEqual({ index: 1, total: 3 });
        expect(ParseShardSpec('3/3')).toEqual({ index: 3, total: 3 });
        expect(() => ParseShardSpec('0/3')).toThrow(/Invalid --shard bounds/);
        expect(() => ParseShardSpec('4/3')).toThrow(/Invalid --shard bounds/);
        expect(() => ParseShardSpec('1/0')).toThrow(/Invalid --shard bounds/);
        expect(() => ParseShardSpec('abc')).toThrow(/Invalid --shard spec/);
    });

    it('orders dependent checks topologically even when declared out of order', () => {
        const registry = {
            leaf: { file: 'leaf.check.mjs', tier: 'db', dependsOn: ['mid'] },
            mid: { file: 'mid.check.mjs', tier: 'db', dependsOn: ['root'] },
            root: { file: 'root.check.mjs', tier: 'db' },
            solo: { file: 'solo.check.mjs', tier: 'db' },
        };
        const ordered = ResolveExecutionOrder(['leaf', 'mid', 'root', 'solo'], registry);
        expect(ordered.indexOf('root')).toBeLessThan(ordered.indexOf('mid'));
        expect(ordered.indexOf('mid')).toBeLessThan(ordered.indexOf('leaf'));
        expect(ordered).toHaveLength(4);
    });

    it('rejects dependency cycles and unknown dependencies loudly', () => {
        const cyclic = {
            a: { file: 'a.check.mjs', tier: 'db', dependsOn: ['b'] },
            b: { file: 'b.check.mjs', tier: 'db', dependsOn: ['a'] },
        };
        expect(() => ResolveExecutionOrder(['a', 'b'], cyclic)).toThrow(/cycle/i);

        const missing = {
            a: { file: 'a.check.mjs', tier: 'db', dependsOn: ['ghost'] },
        };
        expect(() => ResolveExecutionOrder(['a'], missing)).toThrow(/unknown check 'ghost'/i);
    });

    it('partitions db tier into 3 disjoint, complete shards preserving worldGroup and dependsOn order', () => {
        const dbNames = Object.entries(CHECK_REGISTRY)
            .filter(([, meta]) => meta.tier === 'db')
            .map(([name]) => name);

        const shards = PartitionIntoShards(dbNames, 3, CHECK_REGISTRY);
        expect(shards).toHaveLength(3);
        for (const shard of shards) {
            expect(shard.length).toBeGreaterThan(0);
        }

        const flattened = shards.flat();
        expect(flattened).toHaveLength(dbNames.length);
        expect(new Set(flattened).size).toBe(dbNames.length);

        const shardOf = new Map();
        const posOf = new Map();
        shards.forEach((shard, sIdx) => {
            shard.forEach((name, pIdx) => {
                shardOf.set(name, sIdx);
                posOf.set(name, pIdx);
            });
        });

        // Every dependsOn edge stays on the same shard and runs strictly before its dependent
        for (const name of dbNames) {
            const entry = CHECK_REGISTRY[name];
            for (const dep of entry.dependsOn ?? []) {
                expect(shardOf.get(dep), `${name} and dep ${dep} must share a shard`).toBe(shardOf.get(name));
                expect(posOf.get(dep), `${dep} must precede ${name}`).toBeLessThan(posOf.get(name));
            }
        }

        // Every worldGroup stays intact on a single shard
        const groupShards = new Map();
        for (const name of dbNames) {
            const wg = CHECK_REGISTRY[name].worldGroup;
            if (!wg) continue;
            if (!groupShards.has(wg)) {
                groupShards.set(wg, shardOf.get(name));
            } else {
                expect(shardOf.get(name), `worldGroup '${wg}' split across shards`).toBe(groupShards.get(wg));
            }
        }
    });

    it('wires sharded db harness and live-api harness into BOTH SQL Server and PostgreSQL lanes', () => {
        const workflow = readFileSync(resolve(REPO_ROOT, '.github/workflows/integration.yml'), 'utf8');
        const sqlJob = workflow.split('\n  integration-sqlserver:\n')[1].split('\n  integration-sqlserver-gate:\n')[0];
        const pgJob = workflow.split('\n  integration-postgres:\n')[1].split('\n  record-integration-pass:\n')[0];

        expect(sqlJob).toContain('node test-harnesses/integration.mjs --tier db --shard=${{ matrix.worker }}/3');
        expect(sqlJob).toContain('node test-harnesses/integration.mjs --tier live-api');

        expect(pgJob).toContain('node test-harnesses/integration.mjs --tier db --shard="${n}/3"');
        expect(pgJob).toContain('node test-harnesses/integration.mjs --tier live-api');
    });

    it('arms Playwright E2E with E2E_ENABLED=true and a non-vacuity receipt guard in release-test.yml', () => {
        const releaseWorkflow = readFileSync(resolve(REPO_ROOT, '.github/workflows/release-test.yml'), 'utf8');
        const e2eJob = releaseWorkflow.split('\n  e2e:\n')[1].split('\n  citizen-builder-smoke:\n')[0];

        expect(e2eJob).toContain("E2E_ENABLED: 'true'");
        expect(e2eJob).toContain('PLAYWRIGHT_JSON_OUTPUT_NAME: /tmp/playwright-results.json');
        expect(e2eJob).toContain('transaction-group-cache.spec.ts');
        expect(e2eJob).toContain('Verify non-vacuous E2E execution');
        expect(e2eJob).toContain('Playwright E2E executed 0 specs');
    });

    it('keeps PostgreSQL KnownFailures baseline at zero entries', () => {
        const baseline = JSON.parse(
            readFileSync(resolve(REPO_ROOT, '.github/integration-known-failures/postgresql.json'), 'utf8')
        );
        expect(Object.keys(baseline.KnownFailures ?? {})).toEqual([]);
    });
});
