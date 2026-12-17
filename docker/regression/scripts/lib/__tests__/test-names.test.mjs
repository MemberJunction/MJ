import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = join(LIB_DIR, '../..');
const REGRESSION_DIR = join(SCRIPTS_DIR, '..');
const TEST_NAMES_SH = join(SCRIPTS_DIR, 'lib/test-names.sh');
const LLM_LANE_MJS = join(REGRESSION_DIR, 'lanes/llm-lane.mjs');
const SCRIPT_LANE_MJS = join(REGRESSION_DIR, 'lanes/script-lane.mjs');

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
            [SCRIPT_LANE_MJS, 'plan', '--repo', repo, '--commit', '4bee4930641f369c'],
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

    it('plans, emits, and filters llm-lane --from runs with commas in test names', () => {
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
