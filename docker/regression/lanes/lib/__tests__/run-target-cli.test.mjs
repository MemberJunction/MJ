import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '../../run-target.mjs');
const SCRIPT_RUN = '20261208-1405-0ea7d349';

function writeJson(path, value) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value)}\n`);
}

function cli(args, env = {}) {
    return execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

describe('run-target.mjs collect and summary', () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'run-target-cli-'));
        const results = join(root, 'targets/next/docker/regression/test-results');
        writeJson(join(results, 'targets/next/20261208-1405.json'), {
            Target: 'next', Ref: 'origin/next', Commit: '0ea7d3496fb08bbe2b3fbadb77011ba8480e1180', Project: 'mj-regression-next',
            ScriptLaneRun: SCRIPT_RUN, ScriptLaneExit: 0, LlmLaneExit: null,
        });
        writeJson(join(results, 'lanes', SCRIPT_RUN, 'script-lane.json'), {
            runId: SCRIPT_RUN, commit: '0ea7d349', appVersion: '6.3.0', passed: ['T001 - Login Smoke'], passedOnRetry: [], failedTwice: [],
            noScript: [], notScriptable: [], notRun: [],
        });
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('collects a target from REGRESSION_TARGETS_DIR and writes its summary', () => {
        const out = join(root, 'results');
        const printed = cli(['collect', '--target', 'next', '--out', out, '--since', '20261208-1400', '--exit', '0'], { REGRESSION_TARGETS_DIR: join(root, 'targets') });
        expect(printed).toContain('Collected next');
        expect(existsSync(join(out, 'next/lanes', SCRIPT_RUN, 'script-lane.json'))).toBe(true);

        const summary = cli(['summary', '--dir', out]);
        expect(summary).toContain('## next');
        expect(summary).toContain('| Passed | 1 | — |');
        expect(summary).toContain('Result: exit 0, no test failed two times.');
    });

    it('collects from the folder that --source names', () => {
        const out = join(root, 'results');
        cli(['collect', '--target', 'next', '--out', out, '--source', join(root, 'targets/next')], { REGRESSION_TARGETS_DIR: join(root, 'elsewhere') });
        expect(existsSync(join(out, 'next/targets/next/20261208-1405.json'))).toBe(true);
    });

    it('exits with code 2 when an option is missing', () => {
        const result = spawnSync(process.execPath, [CLI, 'collect', '--target', 'next'], { encoding: 'utf8' });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('--out');
    });
});
