import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Runs a copy of the script, because it always writes the baseline file next to itself. */
describe('perf:update-baseline and PB18 re-measurements', () => {
    let dir: string;
    let baselinePath: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-baseline-'));
        fs.mkdirSync(path.join(dir, 'scripts'));
        fs.mkdirSync(path.join(dir, 'benchmark-logs'));
        fs.copyFileSync(path.join(PACKAGE_DIR, 'scripts/update-perf-baseline.mjs'), path.join(dir, 'scripts/update-perf-baseline.mjs'));
        baselinePath = path.join(dir, 'benchmark-logs/wave4-baseline.json');
        fs.copyFileSync(path.join(PACKAGE_DIR, 'benchmark-logs/wave4-baseline.json'), baselinePath);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const updateFrom = (remeasurements?: Array<{ Metric: string; SlownessFactors: number[]; ClearedByRepeat: boolean }>) => {
        const reportPath = path.join(dir, 'latest.json');
        const report = { Platform: 'sqlserver', Primitives: { DatestampsOnly10SavesMs: 987 }, Remeasurements: remeasurements };
        fs.writeFileSync(reportPath, JSON.stringify(report));
        const args = ['scripts/update-perf-baseline.mjs', '--target', 'ci', '--from', reportPath, '--commit', 'abc'];
        const run = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
        const saved = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
        return { Exit: run.status, Stderr: run.stderr, SavedMs: saved.CIBaseline.Primitives.DatestampsOnly10SavesMs, Gates: saved.Gates };
    };

    it('refuses a report whose metric was cleared by a repeat, and leaves the baseline alone', () => {
        const before = fs.readFileSync(baselinePath, 'utf8');
        const result = updateFrom([
            { Metric: 'PB13', SlownessFactors: [2.1, 2, 2.2], ClearedByRepeat: false },
            { Metric: 'PB7', SlownessFactors: [1.9, 1.05], ClearedByRepeat: true },
        ]);
        expect(result.Exit).not.toBe(0);
        expect(result.Stderr).toContain('stalled first timing for PB7,');
        expect(fs.readFileSync(baselinePath, 'utf8')).toBe(before);
    });

    it.each([
        ['has no repeats', undefined],
        ['stayed slow on every repeat', [{ Metric: 'PB13', SlownessFactors: [2.1, 2, 2.2], ClearedByRepeat: false }]],
    ])('accepts a report that %s, and keeps the runner-speed shares', (_name, remeasurements) => {
        const result = updateFrom(remeasurements);
        expect(result).toMatchObject({ Exit: 0, SavedMs: 987 });
        expect(result.Gates.RunnerIndependentShare.CIBaseline.PB13).toBeGreaterThan(0);
    });
});
