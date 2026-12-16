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
});
