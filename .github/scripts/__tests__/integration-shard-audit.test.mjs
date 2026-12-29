import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { audit, serverTests, timings } from '../integration-shard-audit.mjs';
import { AssignTestsToShard } from '../../../packages/TestingFramework/Engine/src/utils/suite-sharding.ts';

function history(tests) {
    const times = (total, seconds) => Object.fromEntries(Array.from({ length: total }, (_, index) =>
        AssignTestsToShard(tests, { index: index + 1, total }).map(t => [t.ID, seconds])).flat());
    return [
        { run: '9', sql: times(9, 12) },
        { run: '10', sql: times(9, 90), pg: times(3, 30) },
        { run: '11', sql: times(9, 100) },
    ];
}

describe('integration weight shadow replay', () => {
    it('reuses real server partitions, leaving client and isolated benchmark out', () => {
        const tests = serverTests();
        expect(tests.map(t => t.ID)).not.toContain('IT128');
        expect(tests.map(t => t.ID)).not.toContain('IT134');
        const result = audit(history(tests).reverse(), '10');
        expect(result.trainingRuns).toEqual(['9']);
        expect(result.sql.count).toBe(2);
        expect(result.pg.count).toBe(1);
        expect(result.drift.length).toBeGreaterThan(0);
        expect(result.drift.every(row => row.proposed === 12)).toBe(true);
    });

    it('keeps explicit estimates and compares both platforms on unseen observations', () => {
        const tests = Array.from({ length: 10 }, (_, i) => ({
            ID: 'IT' + (500 + i), Name: 'IT' + (500 + i),
            Configuration: i === 0 ? '{"estimatedDurationSeconds":50}' : '{}',
        }));
        const result = audit(history(tests), '10', tests);
        expect(result.drift.some(row => row.id === 'IT500')).toBe(false);
        expect(result.sql.samples[0].before).toBe(180);
        expect(result.pg.samples[0].before).toBe(150);
        expect(result.fasterOnBoth).toBe(false);
    });

    it('rejects duplicates, stale shard assignments, invalid times and absent holdouts', () => {
        const tests = serverTests();
        const [train, unseen, sqlOnly] = history(tests);
        expect(() => audit([train, train, unseen], '10', tests)).toThrow(/unique/);
        expect(() => audit([train, sqlOnly], '10', tests)).toThrow(/unseen/);
        const reordered = Object.fromEntries(Object.entries(train.sql).reverse());
        expect(() => audit([{ ...train, sql: reordered }, unseen], '10', tests)).toThrow(/mismatch/);
        unseen.pg[tests[0].ID] = -1;
        expect(() => audit([train, unseen], '10', tests)).toThrow(/mismatch/);
        delete unseen.pg[tests[0].ID];
        expect(() => audit([train, unseen], '10', tests)).toThrow(/mismatch/);
    });

    it('retains only allowed timing fields from job output and rejects repeated samples', () => {
        const allowed = new Set(['IT01']);
        const text = 'prefix "testName": "IT01 - title",\n"durationMs": 1234,\n"durationMs": 999';
        expect(timings(text + '\n"testName": "IT02"\n"durationMs": 33', allowed)).toEqual({ IT01: 1.234 });
        expect(() => timings(text + '\n' + text, allowed)).toThrow(/Duplicate/);
    });

    it('matches and audits append-only IT-MJ-NNNN and legacy IT30 while filtering out transport: "client"', () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'mj-shard-audit-'));
        try {
            const suitesDir = join(tempDir, 'test-suites');
            const testsDir = join(tempDir, 'tests', 'integration');
            mkdirSync(suitesDir, { recursive: true });
            mkdirSync(testsDir, { recursive: true });

            const suiteMembers = [
                { Name: 'IT30 - Conversation Compaction', File: '.IT30-compaction.json', Config: { transport: 'server' }, Sequence: 10 },
                { Name: 'IT-MJ-0351 - Universal Server Test', File: '.IT-MJ-0351-universal.json', Config: { transport: 'server' }, Sequence: 20 },
                { Name: 'IT-COMMON-0001 - Common Server Test', File: '.IT-COMMON-0001-common.json', Config: { transport: 'server' }, Sequence: 30 },
            ];

            writeFileSync(
                join(suitesDir, '.integration-suite.json'),
                JSON.stringify([
                    {
                        fields: { Name: 'Integration Tests — Deterministic' },
                        relatedEntities: {
                            'MJ: Test Suite Tests': suiteMembers.map(entry => ({
                                fields: {
                                    TestID: `@lookup:MJ: Tests.Name=${entry.Name}`,
                                    Sequence: entry.Sequence,
                                    Status: 'Active',
                                },
                            })),
                        },
                    },
                ])
            );

            for (const entry of suiteMembers) {
                writeFileSync(
                    join(testsDir, entry.File),
                    JSON.stringify([{ fields: { Name: entry.Name, Configuration: entry.Config } }])
                );
            }

            const metadataRoot = pathToFileURL(tempDir + '/');
            const resolved = serverTests(metadataRoot);
            expect(resolved.map(t => t.ID)).toEqual(['IT30', 'IT-MJ-0351', 'IT-COMMON-0001']);

            const allowed = new Set(resolved.map(t => t.ID));
            const log = [
                '"testName": "IT30 - Conversation Compaction",\n"durationMs": 15000',
                '"testName": "IT-MJ-0351 - Universal Server Test",\n"durationMs": 22000',
                '"testName": "IT-COMMON-0001 - Common Server Test",\n"durationMs": 5000',
            ].join('\n');
            expect(timings(log, allowed)).toEqual({
                IT30: 15,
                'IT-MJ-0351': 22,
                'IT-COMMON-0001': 5,
            });

            const result = audit(history(resolved), '10', resolved);
            expect(result.serverTests).toBe(3);
            expect(result.drift.map(d => d.id)).toEqual(expect.arrayContaining(['IT30', 'IT-MJ-0351', 'IT-COMMON-0001']));
        } finally {
            rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('filters out IT-MJ-0351 when its Configuration specifies transport: "client"', () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'mj-shard-audit-client-'));
        try {
            const suitesDir = join(tempDir, 'test-suites');
            const testsDir = join(tempDir, 'tests', 'integration');
            mkdirSync(suitesDir, { recursive: true });
            mkdirSync(testsDir, { recursive: true });

            const suiteMembers = [
                { Name: 'IT30 - Legacy Server Test', File: '.IT30-legacy.json', Config: { transport: 'server' }, Sequence: 10 },
                { Name: 'IT-MJ-0351 - Universal Client Test', File: '.IT-MJ-0351-client.json', Config: { transport: 'client' }, Sequence: 20 },
            ];

            writeFileSync(
                join(suitesDir, '.integration-suite.json'),
                JSON.stringify([
                    {
                        fields: { Name: 'Integration Tests — Deterministic' },
                        relatedEntities: {
                            'MJ: Test Suite Tests': suiteMembers.map(entry => ({
                                fields: {
                                    TestID: `@lookup:MJ: Tests.Name=${entry.Name}`,
                                    Sequence: entry.Sequence,
                                    Status: 'Active',
                                },
                            })),
                        },
                    },
                ])
            );

            for (const entry of suiteMembers) {
                writeFileSync(
                    join(testsDir, entry.File),
                    JSON.stringify([{ fields: { Name: entry.Name, Configuration: entry.Config } }])
                );
            }

            const metadataRoot = pathToFileURL(tempDir + '/');
            const resolved = serverTests(metadataRoot);
            expect(resolved.map(t => t.ID)).toEqual(['IT30']);
            expect(resolved.map(t => t.ID)).not.toContain('IT-MJ-0351');

            const allowed = new Set(resolved.map(t => t.ID));
            const log = [
                '"testName": "IT30 - Legacy Server Test",\n"durationMs": 4000',
                '"testName": "IT-MJ-0351 - Universal Client Test",\n"durationMs": 9000',
            ].join('\n');
            expect(timings(log, allowed)).toEqual({ IT30: 4 });
        } finally {
            rmSync(tempDir, { recursive: true, force: true });
        }
    });
});
