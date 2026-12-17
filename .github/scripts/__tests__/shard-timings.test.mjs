import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planShards, reportTimingReviews } from '../plan-test-shards.mjs';
import { analyzeTimings, wholeTestSeconds } from '../shard-timings.mjs';
import { readJobSteps, readJobNeeds } from './lib/workflow.mjs';

describe('whole-package Turbo observations', () => {
    const task = { task: 'test', package: 'a', cache: { status: 'MISS' }, cliArguments: [],
        execution: { startTime: 100, endTime: 2600, exitCode: 0 } };
    const whole = new Set(['a']);
    it('retains only the package and wall seconds for a successful miss', () => {
        expect(wholeTestSeconds([task], whole)).toEqual({ a: 2.5 });
    });
    it.each([
        { cache: { status: 'HIT' } }, { cache: {} }, { task: 'build' }, { package: 'split' },
        { cliArguments: ['--shard=1/2'] }, { execution: { ...task.execution, exitCode: 1 } },
        { execution: { ...task.execution, startTime: -1 } }, { execution: { ...task.execution, endTime: 5 } },
    ])('ignores non-observations %j', (override) => {
        expect(wholeTestSeconds([{ ...task, ...override }], whole)).toEqual({});
    });
    it('drops duplicate observations', () => {
        expect(wholeTestSeconds([task, task], whole)).toEqual({});
    });
    it('bounds medians against static weights and falls back on old, damaged or missing data', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-times-'));
        const weights = { packages: { a: 100, b: 100, c: 100, d: 100 }, defaultSeconds: 4 };
        const now = Date.now();
        try {
            expect(analyzeTimings(weights, join(dir, 'missing')).weights).toEqual(weights);
            for (const [i, a] of [89, 105, 99, 93, 118, 123].entries()) {
                writeFileSync(join(dir, 'timing-' + i + '-1.json'), JSON.stringify({
                    at: now - 10 + i, seconds: { a, b: 300, c: 1, d: -5, unweighted: 600 },
                }));
            }
            writeFileSync(join(dir, 'timing-10-1.json'), JSON.stringify({ at: 1, seconds: { d: 123 } }));
            writeFileSync(join(dir, 'timing-11-1.json'), 'bad');
            expect(analyzeTimings(weights, dir, { now }).weights).toEqual({ packages: { a: 105, b: 125, c: 75, d: 100 }, defaultSeconds: 4 });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    it('flags sustained drift and balances new suites without changing split decisions or scope', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-times-'));
        const now = Date.now();
        const selected = new Set(['grew', 'new', 'stable', 'slow', 'spike', 'duplicate', 'small']);
        const original = { packages: { grew: 100, stable: 400, slow: 600 }, defaultSeconds: 4 };
        try {
            for (const [i, spike] of [5, 6, 900, 950].entries()) {
                const seconds = { grew: 160, new: 700, stable: 500, slow: 560, spike, duplicate: 700, small: 59, removed: 800 };
                writeFileSync(join(dir, `timing-${i}-1.json`), JSON.stringify({ at: now - i, seconds }));
                if (i < 2) writeFileSync(join(dir, `timing-${i}-2.json`), JSON.stringify({ at: now - i, seconds: { duplicate: 700 } }));
            }
            const { weights, packingHints, reviews } = analyzeTimings(original, dir, { selected, now, splitThresholdSeconds: 540 });
            expect(weights.packages).toEqual({ grew: 125, stable: 500, slow: 560 });
            expect(packingHints).toEqual(new Map([['new', 540]]));
            const summary = join(dir, 'summary');
            reportTimingReviews(reviews, summary);
            const text = readFileSync(summary, 'utf8');
            expect(text).toContain('`grew` | 100 | 160.0 | 4 | Refresh weight');
            expect(text).toContain('`new` | — | 700.0 | 4 | Add weight, Review split');
            expect(text).toContain('`slow` | 600 | 560.0 | 4 | Review split');
            expect(text).not.toMatch(/stable|duplicate|spike|small|removed/);
            expect(() => reportTimingReviews(reviews, dir)).not.toThrow();

            // Without the hint, the 700s suite shares a bin with a 125s task.
            const names = ['grew', 'new', 'stable'];
            const commands = new Map(names.map(name => [name, 'vitest run']));
            const baseline = planShards(names, 2, weights);
            expect(baseline.find(s => s.packages.includes('new')).packages).toBe('grew,new');
            for (const broadShards of [undefined, 6]) {
                const options = { ...weights, splitThresholdSeconds: 540, commands, broadShards, packingHints };
                const shards = planShards(names, 2, options);
                expect(shards.flatMap(s => s.packages.split(',')).sort()).toEqual(names);
                expect(shards.find(s => s.packages === 'new')?.weight).toBe(543);
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    it('publishes timings only after a green next backstop and never summarizes a split task', () => {
        const step = (job, name) => readJobSteps(job).find((s) => s.name === name).body.join('\n');
        const run = step('test', 'Run unit tests');
        const save = step('cleanup', 'Save green next shard timings');
        for (const body of [run, save, step('test', 'Stage whole-package timings only')]) {
            expect(body).toContain("(github.event_name == 'push' || github.event_name == 'schedule') && github.ref_name == 'next'");
        }
        expect(run).toContain('if [[ "$COLLECT_TIMINGS" == true ]]; then SUMMARY+=(--summarize)');
        expect(run.match(/npx turbo run test .*SUMMARY.*/g)).toHaveLength(1);
        expect(run).not.toMatch(/--only .*SUMMARY/);
        expect(readJobNeeds('cleanup')).toContain('unit-tests');
        expect(save).toContain("needs.unit-tests.result == 'success'");
        expect(save).toContain('path: .turbo/shard-timings');
        expect(step('build', 'Restore next shard timings')).toContain('actions/cache/restore');
    });
});
