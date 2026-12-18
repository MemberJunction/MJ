import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTestNames, formatTestNames, parseTestNames } from '../test-names.cjs';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = join(LIB_DIR, '../..');
const REGRESSION_DIR = join(SCRIPTS_DIR, '..');
const REPO_ROOT = join(REGRESSION_DIR, '../..');
const TEST_NAMES_CJS = join(SCRIPTS_DIR, 'lib/test-names.cjs');
const TEST_NAMES_SH = join(SCRIPTS_DIR, 'lib/test-names.sh');
const LLM_LANE_MJS = join(REGRESSION_DIR, 'lanes/llm-lane.mjs');
const SCRIPT_LANE_MJS = join(REGRESSION_DIR, 'lanes/script-lane.mjs');
const RUN_STACK_SH = join(REPO_ROOT, '.claude/skills/regression-replay-pr/scripts/run-stack.sh');

const COMMA_TEST_A = 'T171 - MJ Meet Diagnostics Drawer, E2EE Banner, and Keyboard Shortcuts';
const COMMA_TEST_B = 'T175 - MJ Meet Instant Meet Now, External Guest /meet/:code, Waiting Room and Moderation';
const PLAIN_TEST = 'T001 - Login Smoke';

function writeJson(path, value) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Runs build_test_name_args in bash and returns the exact TEST_ARGS array. */
function runBuildTestNameArgs(testNamesEnv) {
    const script = [
        'set -e',
        `SCRIPTS="${SCRIPTS_DIR}"`,
        `source "${TEST_NAMES_SH}"`,
        'build_test_name_args > /dev/null',
        'printf "%s\\0" "${TEST_ARGS[@]}"',
    ].join('\n');
    const env = { ...process.env };
    if (testNamesEnv === undefined) {
        delete env.TEST_NAMES;
    } else {
        env.TEST_NAMES = testNamesEnv;
    }
    const out = execFileSync('bash', ['-c', script], { env });
    if (out.length === 0) return [];
    const parts = out.toString('utf8').split('\0');
    parts.pop();
    return parts;
}

/** Runs build_test_name_args in bash and returns the raw spawnSync result. */
function spawnBuildTestNameArgs(testNamesEnv) {
    const script = [
        'set -e',
        `SCRIPTS="${SCRIPTS_DIR}"`,
        `source "${TEST_NAMES_SH}"`,
        'build_test_name_args',
    ].join('\n');
    return spawnSync('bash', ['-c', script], {
        env: { ...process.env, TEST_NAMES: testNamesEnv },
        encoding: 'utf8',
    });
}

describe('test-names.cjs codec', () => {
    it('parses JSON arrays, legacy comma lists, single names, bracketed legacy names, and invalid/empty values', () => {
        expect(parseTestNames(JSON.stringify([COMMA_TEST_A, PLAIN_TEST]))).toEqual([COMMA_TEST_A, PLAIN_TEST]);
        expect(parseTestNames('T001 - Login Smoke, T002 - Open Record')).toEqual(['T001 - Login Smoke', 'T002 - Open Record']);
        expect(parseTestNames('T001 - Login Smoke')).toEqual(['T001 - Login Smoke']);
        expect(parseTestNames('[T010] - x, T011 - y')).toEqual(['[T010] - x', 'T011 - y']);
        expect(parseTestNames('["a", 5]')).toEqual(['["a"', '5]']);
        expect(parseTestNames('')).toEqual([]);
        expect(parseTestNames('   ')).toEqual([]);
    });

    it('formats and counts test names containing commas accurately via API and --count CLI', () => {
        const encoded = formatTestNames([COMMA_TEST_A, COMMA_TEST_B]);
        expect(countTestNames(encoded)).toBe(2);
        const cliCount = execFileSync(process.execPath, [TEST_NAMES_CJS, '--count', encoded], { encoding: 'utf8' }).trim();
        expect(cliCount).toBe('2');
        expect(formatTestNames([])).toBe('');
    });
});

describe('test-names.sh build_test_name_args', () => {
    it('preserves commas in JSON-encoded TEST_NAMES', () => {
        const encoded = JSON.stringify([COMMA_TEST_A, PLAIN_TEST]);
        expect(runBuildTestNameArgs(encoded)).toEqual([
            '--test',
            COMMA_TEST_A,
            '--test',
            PLAIN_TEST,
        ]);
    });

    it('fails closed when TEST_NAMES is set but yields zero names', () => {
        for (const bad of ['[]', '[""]', '   ']) {
            const res = spawnBuildTestNameArgs(bad);
            expect(res.status, `expected non-zero exit for TEST_NAMES=${JSON.stringify(bad)}`).not.toBe(0);
            expect(res.stderr).toContain('TEST_NAMES');
        }
    });
});

describe('lane scripts with commas in test names', () => {
    let repo;

    beforeEach(() => {
        repo = mkdtempSync(join(tmpdir(), 'regression-commas-'));
        writeJson(join(repo, 'packages/MJCore/package.json'), { name: '@memberjunction/core', version: '6.3.0-edge.5' });
        writeJson(join(repo, 'metadata-optional/regression-test/tests/regression/.T001-login.json'), {
            fields: {
                Name: PLAIN_TEST,
                Tags: ['regression'],
                Configuration: { ReplayScript: '@file:regression/scripts/t001.json' },
            },
        });
        writeJson(join(repo, 'metadata-optional/regression-test/tests/regression/.T171-meet.json'), {
            fields: {
                Name: COMMA_TEST_A,
                Tags: ['regression'],
                Configuration: { ReplayScript: '@file:regression/scripts/t171.json' },
            },
        });
        writeJson(join(repo, 'metadata-optional/regression-test/tests/regression/.T175-meet.json'), {
            fields: {
                Name: COMMA_TEST_B,
                Tags: ['regression'],
                Configuration: {},
            },
        });
    });

    afterEach(() => {
        rmSync(repo, { recursive: true, force: true });
    });

    it('plans, emits, and filters script-lane test names containing commas without losing commas', () => {
        const runId = execFileSync(
            process.execPath,
            [SCRIPT_LANE_MJS, 'plan', '--repo', repo, '--commit', '4bee4930641f369c', '--tests', JSON.stringify([PLAIN_TEST, COMMA_TEST_A])],
            { encoding: 'utf8' },
        ).trim();

        const encodedNames = execFileSync(
            process.execPath,
            [SCRIPT_LANE_MJS, 'names', '--repo', repo, '--run', runId],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedNames)).toEqual([
            '--test',
            PLAIN_TEST,
            '--test',
            COMMA_TEST_A,
        ]);

        const resultsPath = join(repo, 'results.json');
        writeJson(resultsPath, {
            testResults: [
                { testName: PLAIN_TEST, status: 'Passed' },
                { testName: COMMA_TEST_A, status: 'Failed' },
            ],
        });
        const encodedFailed = execFileSync(
            process.execPath,
            [SCRIPT_LANE_MJS, 'failed', '--repo', repo, '--run', runId, '--results', resultsPath],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedFailed)).toEqual([
            '--test',
            COMMA_TEST_A,
        ]);
    });

    it('plans, emits, cleans, and filters llm-lane --from runs with commas in test names', () => {
        const scriptRunId = '20261217-2201-4bee4930';
        writeJson(join(repo, 'docker/regression/test-results/lanes', scriptRunId, 'script-lane.json'), {
            runId: scriptRunId,
            commit: '4bee4930641f369c',
            appVersion: '6.3.0-edge.5',
            passed: [PLAIN_TEST],
            passedOnRetry: [],
            failedTwice: [{ name: COMMA_TEST_A, reason: 'diverged' }],
            noScript: [COMMA_TEST_B],
            notScriptable: [],
            notRun: [],
        });

        const llmRunId = execFileSync(
            process.execPath,
            [LLM_LANE_MJS, 'plan', '--repo', repo, '--commit', '4bee4930641f369c', '--from', scriptRunId],
            { encoding: 'utf8' },
        ).trim();

        const encodedNames = execFileSync(
            process.execPath,
            [LLM_LANE_MJS, 'names', '--repo', repo, '--run', llmRunId],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedNames)).toEqual([
            '--test',
            COMMA_TEST_A,
            '--test',
            COMMA_TEST_B,
        ]);

        const resultsPath = join(repo, 'llm-results.json');
        writeJson(resultsPath, {
            testResults: [
                { testName: COMMA_TEST_A, status: 'Failed' },
                { testName: COMMA_TEST_B, status: 'Passed' },
            ],
        });
        const runLogPath = join(repo, 'llm-run1.log');
        writeFileSync(
            runLogPath,
            `[ComputerUseTestDriver] [T175] Not recording trace: the model ran after a failed replay\n`,
        );

        const encodedClean = execFileSync(
            process.execPath,
            [LLM_LANE_MJS, 'clean', '--repo', repo, '--run', llmRunId, '--results', resultsPath, '--log', runLogPath],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedClean)).toEqual([
            '--test',
            COMMA_TEST_A,
            '--test',
            COMMA_TEST_B,
        ]);

        const encodedFailed = execFileSync(
            process.execPath,
            [LLM_LANE_MJS, 'failed', '--repo', repo, '--run', llmRunId, '--results', resultsPath],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedFailed)).toEqual([
            '--test',
            COMMA_TEST_A,
        ]);

        const retryResultsPath = join(repo, 'llm-retry-results.json');
        writeJson(retryResultsPath, {
            testResults: [{ testName: COMMA_TEST_A, status: 'Failed' }],
        });
        const encodedFailedTwice = execFileSync(
            process.execPath,
            [LLM_LANE_MJS, 'failed', '--repo', repo, '--run', llmRunId, '--results', retryResultsPath, '--names', encodedFailed],
            { encoding: 'utf8' },
        ).trim();

        expect(runBuildTestNameArgs(encodedFailedTwice)).toEqual([
            '--test',
            COMMA_TEST_A,
        ]);
    });
});

describe('regression-replay-pr run-stack.sh', () => {
    let tmpDir;

    beforeEach(() => {
        tmpDir = mkdtempSync(join(tmpdir(), 'run-stack-commas-'));
    });

    afterEach(() => {
        rmSync(tmpDir, { recursive: true, force: true });
    });

    it('encodes comma-containing test names as JSON in TEST_NAMES instead of rejecting them', () => {
        const wt = join(tmpDir, 'wt');
        const binDir = join(tmpDir, 'bin');
        const capturedEnvFile = join(tmpDir, 'captured-test-names.txt');
        mkdirSync(join(wt, 'docker/regression/.docker-generated/MJExplorer-forms'), { recursive: true });
        mkdirSync(join(wt, 'docker/regression/scripts/lib'), { recursive: true });
        mkdirSync(binDir, { recursive: true });
        writeFileSync(join(wt, 'docker/regression/.env.test'), '');
        writeFileSync(join(wt, 'docker/regression/docker-compose.test.yml'), '');
        writeFileSync(
            join(wt, 'docker/regression/scripts/lib/test-names.cjs'),
            execFileSync('cat', [TEST_NAMES_CJS]),
        );

        const fakeDocker = join(binDir, 'docker');
        writeFileSync(
            fakeDocker,
            `#!/usr/bin/env bash
for arg in "$@"; do
  if [ "$arg" = "up" ]; then
    printf '%s' "$TEST_NAMES" > "${capturedEnvFile}"
    exit 99
  fi
done
exit 0
`,
        );
        chmodSync(fakeDocker, 0o755);

        const res = spawnSync('bash', [RUN_STACK_SH, wt, COMMA_TEST_A, PLAIN_TEST], {
            env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
            encoding: 'utf8',
        });

        expect(res.stderr).not.toContain('cannot contain a comma');
        const captured = execFileSync('cat', [capturedEnvFile], { encoding: 'utf8' });
        expect(captured).toBe(JSON.stringify([COMMA_TEST_A, PLAIN_TEST]));
    });
});
