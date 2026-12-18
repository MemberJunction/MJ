import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ApplyCollectedScripts } from '../apply-scripts.mjs';

const LLM_RUN = '20261212-0615-78671341';
const RUN1_DIR = 'run-20261212T061600Z';
const RUN2_DIR = 'run-20261212T064500Z';

function write(path, text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
}

function writeJson(path, value) {
    write(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeJsonl(path, rows) {
    write(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function makeTestFile(repo, fileName, name, replayScript) {
    const config = replayScript ? { ReplayScript: replayScript, Timeout: 60 } : { Timeout: 60 };
    writeJson(join(repo, 'metadata-optional/regression-test/tests/regression', fileName), {
        fields: { Name: name, Tags: ['regression'], Configuration: config },
    });
}

function makeRepo(root) {
    const repo = join(root, 'repo');
    makeTestFile(repo, '.T050-first.json', 'T050 - First Test');
    makeTestFile(repo, '.T051-retry.json', 'T051 - Retry Test', '@file:regression/scripts/t051-retry-test.json');
    writeJson(join(repo, 'metadata-optional/regression-test/tests/regression/scripts/t051-retry-test.json'), {
        version: 1,
        steps: [{ action: 'click', target: 'old-button' }],
    });
    makeTestFile(repo, '.T096-stale.json', 'T096 - Stale Test', '@file:regression/scripts/t096-stale-test.json');
    writeJson(join(repo, 'metadata-optional/regression-test/tests/regression/scripts/t096-stale-test.json'), {
        version: 1,
        steps: [{ action: 'click', target: 'stale-button' }],
    });
    makeTestFile(repo, '.T057-unscriptable.json', 'T057 - Unscriptable Test');
    writeJson(join(repo, 'metadata-optional/regression-test/not-scriptable.json'), {
        'T050 - First Test': { reason: 'old reason', since: '2026-11-01' },
    });
    return repo;
}

function makeCollected(root, overrides = {}) {
    const dir = join(root, 'collected/next');
    const laneDir = join(dir, 'lanes', LLM_RUN);

    writeJson(join(dir, 'collect.json'), {
        Target: 'next',
        Source: '/data/targets/next',
        Since: '20261212-0600',
        Exit: 0,
        Record: 'targets/next/20261212-0605.json',
        ScriptLaneRun: '20261212-0605-78671341',
        LlmLaneRun: LLM_RUN,
        RunDirs: [RUN1_DIR, RUN2_DIR],
        Missing: [],
        ...overrides.manifest,
    });

    writeJson(join(dir, RUN1_DIR, 'results.json'), {
        testResults: overrides.firstRun ?? [
            { testName: 'T050 - First Test', status: 'Passed' },
            { testName: 'T051 - Retry Test', status: 'Passed' },
            { testName: 'T057 - Unscriptable Test', status: 'Passed' },
            { testName: 'T096 - Stale Test', status: 'Passed' },
        ],
    });

    writeJson(join(dir, RUN2_DIR, 'results.json'), {
        testResults: overrides.retryRun ?? [
            { testName: 'T051 - Retry Test', status: 'Passed' },
        ],
    });

    const newT050Script = { version: 1, steps: [{ action: 'click', target: 'new-t050' }] };
    const staleSnapshotT050Script = { version: 1, steps: [{ action: 'click', target: 'snapshot-t050-should-not-win' }] };
    const oldT051Script = { version: 1, steps: [{ action: 'click', target: 'old-button' }] };
    const renewedT051Script = { version: 1, steps: [{ action: 'click', target: 'renewed-t051' }] };

    writeJsonl(join(laneDir, 'export1.jsonl'), overrides.export1 ?? [
        { Name: 'T050 - First Test', Pending: JSON.stringify(newT050Script) },
        { Name: 'T051 - Retry Test', Script: JSON.stringify(oldT051Script) },
    ]);

    writeJsonl(join(laneDir, 'export2.jsonl'), overrides.export2 ?? [
        { Name: 'T050 - First Test', Script: JSON.stringify(staleSnapshotT050Script) },
        { Name: 'T051 - Retry Test', Pending: JSON.stringify(renewedT051Script) },
    ]);

    writeJson(join(laneDir, 'llm-lane.json'), {
        runId: LLM_RUN,
        commit: '78671341aa',
        appVersion: '6.3.0',
        input: { fromScriptLane: '20261212-0605-78671341', all: false },
        runs: {
            first: `/data/targets/next/docker/regression/test-results/${RUN1_DIR}/results.json`,
            retry: `/data/targets/next/docker/regression/test-results/${RUN2_DIR}/results.json`,
        },
        newScript: ['T050 - First Test', 'T051 - Retry Test'],
        scriptKept: [],
        passedNoScript: [{ name: 'T057 - Unscriptable Test', reason: 'control with no role' }],
        staleScript: [{ name: 'T096 - Stale Test', reason: 'step 4 drag is not recordable' }],
        passedOnRetry: [],
        failedTwice: [],
        notRun: [],
        ...overrides.llmLane,
    });

    write(join(laneDir, 'script-pr-body.md'), overrides.prBody ?? `LLM lane run ${LLM_RUN} on 78671341aa (MJ 6.3.0).\n\n## New and renewed scripts\n\n- T050 - First Test\n- T051 - Retry Test\n`);

    return dir;
}

describe('ApplyCollectedScripts', () => {
    let root;
    let repo;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'apply-scripts-test-'));
        repo = makeRepo(root);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('writes new and renewed scripts from the winning run export, removes stale scripts, updates not-scriptable.json, and writes the PR body', () => {
        const dir = makeCollected(root);
        const outBody = join(root, 'pr-body.md');

        const result = ApplyCollectedScripts({
            Repo: repo,
            Dir: dir,
            OutBody: outBody,
            RunUrl: 'https://github.com/MemberJunction/MJ/actions/runs/48925904865',
        });

        expect(result).toEqual({
            Changed: true,
            Reason: 'applied',
            NewScripts: ['T050 - First Test', 'T051 - Retry Test'],
            RemovedScripts: ['T096 - Stale Test'],
            NotScriptableChanged: true,
        });

        // T050 passed only in run1, so it must take export1 (not the restored snapshot row from export2).
        const t050Script = JSON.parse(readFileSync(join(repo, 'metadata-optional/regression-test/tests/regression/scripts/t050-first-test.json'), 'utf8'));
        expect(t050Script.steps[0].target).toBe('new-t050');
        const t050Test = JSON.parse(readFileSync(join(repo, 'metadata-optional/regression-test/tests/regression/.T050-first.json'), 'utf8'));
        expect(t050Test.fields.Configuration.ReplayScript).toBe('@file:regression/scripts/t050-first-test.json');

        // T051 passed cleanly in run2, so it must take export2 (even when not listed in passedOnRetry).
        const t051Script = JSON.parse(readFileSync(join(repo, 'metadata-optional/regression-test/tests/regression/scripts/t051-retry-test.json'), 'utf8'));
        expect(t051Script.steps[0].target).toBe('renewed-t051');

        // T096 had a stale script, so its reference and script file are removed.
        expect(existsSync(join(repo, 'metadata-optional/regression-test/tests/regression/scripts/t096-stale-test.json'))).toBe(false);
        const t096Test = JSON.parse(readFileSync(join(repo, 'metadata-optional/regression-test/tests/regression/.T096-stale.json'), 'utf8'));
        expect(t096Test.fields.Configuration.ReplayScript).toBeUndefined();

        // not-scriptable.json removes T050 (now scripted) and adds T057 and T096 with the LLM run date.
        const notScriptable = JSON.parse(readFileSync(join(repo, 'metadata-optional/regression-test/not-scriptable.json'), 'utf8'));
        expect(notScriptable).toEqual({
            'T057 - Unscriptable Test': { reason: 'control with no role', since: '2026-12-12' },
            'T096 - Stale Test': { reason: 'step 4 drag is not recordable', since: '2026-12-12' },
        });

        // PR body includes script-pr-body.md content and the workflow run URL.
        const body = readFileSync(outBody, 'utf8');
        expect(body).toContain(`LLM lane run ${LLM_RUN}`);
        expect(body).toContain('- T050 - First Test');
        expect(body).toContain('https://github.com/MemberJunction/MJ/actions/runs/48925904865');
    });

    it('is a no-op when the collected folder has no LLM lane run', () => {
        const dir = makeCollected(root, { manifest: { LlmLaneRun: null } });
        const result = ApplyCollectedScripts({ Repo: repo, Dir: dir });
        expect(result).toEqual({
            Changed: false,
            Reason: 'no-llm-lane',
            NewScripts: [],
            RemovedScripts: [],
            NotScriptableChanged: false,
        });
    });

    it('is a no-op when the collected folder does not exist', () => {
        const result = ApplyCollectedScripts({ Repo: repo, Dir: join(root, 'missing') });
        expect(result.Changed).toBe(false);
        expect(result.Reason).toBe('no-manifest');
    });

    it('is idempotent when applied a second time against the updated checkout', () => {
        const dir = makeCollected(root);
        expect(ApplyCollectedScripts({ Repo: repo, Dir: dir }).Changed).toBe(true);
        const second = ApplyCollectedScripts({ Repo: repo, Dir: dir });
        expect(second).toEqual({
            Changed: false,
            Reason: 'up-to-date',
            NewScripts: [],
            RemovedScripts: [],
            NotScriptableChanged: false,
        });
    });

    it('throws when an exported script is missing for a test in newScript', () => {
        const dir = makeCollected(root, { export1: [], export2: [] });
        expect(() => ApplyCollectedScripts({ Repo: repo, Dir: dir })).toThrow('Missing exported script for T050 - First Test');
    });

    it('skips a test that no longer exists in the target branch checkout', () => {
        const dir = makeCollected(root, {
            llmLane: {
                newScript: ['T999 - Deleted Test'],
                passedNoScript: [],
                staleScript: [],
            },
            firstRun: [{ testName: 'T999 - Deleted Test', status: 'Passed' }],
            retryRun: [],
            export1: [{ Name: 'T999 - Deleted Test', Pending: JSON.stringify({ version: 1, steps: [] }) }],
            export2: [],
        });

        const result = ApplyCollectedScripts({ Repo: repo, Dir: dir });
        expect(result.Changed).toBe(false);
        expect(result.Reason).toBe('up-to-date');
    });

    it('rejects a path-traversal LlmLaneRun id in collect.json', () => {
        const dir = makeCollected(root, { manifest: { LlmLaneRun: '../escape' } });
        expect(() => ApplyCollectedScripts({ Repo: repo, Dir: dir })).toThrow('Not a lane run id');
    });

    it('rejects a runs.first path whose parent directory is not a run-* folder', () => {
        const dir = makeCollected(root, {
            llmLane: {
                runs: { first: '/app/test-results/not-a-run/results.json', retry: null },
            },
        });
        expect(() => ApplyCollectedScripts({ Repo: repo, Dir: dir })).toThrow('Not a run directory');
    });
});
