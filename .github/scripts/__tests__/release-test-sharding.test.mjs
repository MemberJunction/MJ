import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Contract tests for the sharded release validation unit-test lane (#6099).
//
// Deliberately hand-parses instead of importing `yaml`, matching ./lib/workflow.mjs and
// turbo-remote-cache-coverage.test.mjs (.github/scripts is not an npm workspace).

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = resolve(HERE, '..', '..', 'workflows');
const RELEASE_WORKFLOW = resolve(WORKFLOW_DIR, 'release-test.yml');
const PUBLISH_WORKFLOW = resolve(WORKFLOW_DIR, 'publish.yml');

const RELEASE_TEXT = readFileSync(RELEASE_WORKFLOW, 'utf8');
const PUBLISH_TEXT = readFileSync(PUBLISH_WORKFLOW, 'utf8');

function readJobNames(text) {
    const lines = text.split('\n');
    const names = [];
    let inJobs = false;
    for (const line of lines) {
        if (/^jobs:\s*$/.test(line)) {
            inJobs = true;
            continue;
        }
        if (!inJobs) continue;
        if (/^\S/.test(line)) break;
        const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (m) names.push(m[1]);
    }
    return names;
}

function readJobBlock(text, jobName) {
    const lines = text.split('\n');
    const out = [];
    let inJob = false;
    for (const line of lines) {
        const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (jobMatch) {
            if (inJob) break;
            inJob = jobMatch[1] === jobName;
            continue;
        }
        if (!inJob) continue;
        if (/^\S/.test(line)) break;
        out.push(line);
    }
    return out.join('\n');
}

function readJobNeeds(text, jobName) {
    const block = readJobBlock(text, jobName);
    const m = /^ {4}needs:\s*(.+?)\s*$/m.exec(block);
    if (!m) return [];
    const raw = m[1].trim();
    return raw.startsWith('[')
        ? raw.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)
        : [raw];
}

function readJobSteps(text, jobName) {
    const lines = readJobBlock(text, jobName).split('\n');
    const steps = [];
    let current = null;
    for (const line of lines) {
        const stepMatch = /^ {6}- name: (.+?)\s*$/.exec(line);
        if (stepMatch) {
            if (current) steps.push(current);
            current = { name: stepMatch[1], body: [] };
            continue;
        }
        if (current) current.body.push(line);
    }
    if (current) steps.push(current);
    return steps;
}

describe('release-test.yml — sharded unit-test graph (#6099)', () => {
    const jobs = readJobNames(RELEASE_TEXT);

    it('declares build, test, explorer-build, unit-tests gate, and cleanup jobs', () => {
        for (const job of ['build', 'test', 'explorer-build', 'unit-tests', 'cleanup']) {
            expect(jobs, `job "${job}"`).toContain(job);
        }
    });

    it('does not run the full suite inside the monolithic unit-tests job', () => {
        const gateBlock = readJobBlock(RELEASE_TEXT, 'unit-tests');
        expect(gateBlock).not.toMatch(/npm test/);
        expect(gateBlock).toMatch(/^ {4}name: Unit Tests \(Vitest\)$/m);
        expect(gateBlock).toMatch(/if:\s*\$\{\{\s*always\(\) && !cancelled\(\) && \(?github\.event_name != 'schedule'(?: \|\| inputs\.force_unit_tests == true)?\)?\s*\}\}/);
        expect(readJobNeeds(RELEASE_TEXT, 'unit-tests')).toEqual(['build', 'test', 'explorer-build']);
    });

    it.each([
        ['success', 'success', 'success', 0],
        ['success', 'failure', 'success', 1],
        ['success', 'success', 'failure', 1],
        ['success', 'success', 'skipped', 1],
        ['success', 'cancelled', 'success', 1],
        ['success', 'skipped', 'success', 1],
        ['failure', 'skipped', 'skipped', 1],
        ['cancelled', 'skipped', 'skipped', 1],
    ])('evaluates unit-tests gate fail-closed for build=%s, test=%s, explorer-build=%s', (build, test, explorer, expectedExit) => {
        const step = readJobSteps(RELEASE_TEXT, 'unit-tests').find((s) => s.name === 'Collect lane results');
        expect(step, 'unit-tests must have a "Collect lane results" step').toBeDefined();
        const script = step.body.slice(step.body.indexOf('        run: |') + 1).join('\n');
        const lanes = { build: { result: build }, test: { result: test }, 'explorer-build': { result: explorer } };
        const dir = mkdtempSync(join(tmpdir(), 'release-verdict-'));
        try {
            const output = join(dir, 'result');
            const res = spawnSync('bash', ['-e', '-c', script], {
                encoding: 'utf8',
                env: { ...process.env, GITHUB_OUTPUT: output, LANES: JSON.stringify(lanes) },
            });
            expect(res.status, res.stderr).toBe(expectedExit);
            expect(readFileSync(output, 'utf8').trim()).toBe(`failed=${expectedExit === 1}`);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('release-test.yml — build and shard fan-out (#6099)', () => {
    it('builds once, type-checks specs, plans shards, and hands off artifacts + cache', () => {
        const buildBlock = readJobBlock(RELEASE_TEXT, 'build');
        expect(buildBlock).toMatch(/if:\s*github\.event_name != 'schedule'/);
        expect(buildBlock).toMatch(/pnpm run build/);
        expect(buildBlock).toMatch(/npx turbo run test:types/);
        expect(buildBlock).toMatch(/node \.github\/scripts\/plan-test-shards\.mjs/);
        expect(buildBlock).toMatch(/name:\s*generated-host-artifacts/);
        expect(buildBlock).toMatch(/if-no-files-found:\s*error/);
        expect(buildBlock).toMatch(/key:\s*turbo-run-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);

        // Restore-only for shared caches: test.yml's next backstop is the canonical writer.
        const saveBlocks = buildBlock.split('uses: actions/cache/save@').slice(1);
        expect(saveBlocks).toHaveLength(1);
        expect(saveBlocks[0]).toMatch(/key:\s*turbo-run-/);
        expect(saveBlocks[0]).not.toMatch(/turbo-v1-|turbo-test-v1-|shard-timings-v1-/);
    });

    it('fans out test shards with fail-fast disabled and bounded per-shard timeout', () => {
        const testBlock = readJobBlock(RELEASE_TEXT, 'test');
        expect(readJobNeeds(RELEASE_TEXT, 'test')).toContain('build');
        expect(testBlock).toMatch(/if:\s*needs\.build\.outputs\.has_tests == 'true'/);
        expect(testBlock).toMatch(/fail-fast:\s*false/);
        expect(testBlock).toMatch(/shard:\s*\$\{\{ fromJSON\(needs\.build\.outputs\.shards\) \}\}/);

        const timeoutMatch = /^ {4}timeout-minutes:\s*(\d+)\s*$/m.exec(testBlock);
        expect(timeoutMatch, 'test shard job must declare timeout-minutes').not.toBeNull();
        expect(Number(timeoutMatch[1])).toBeLessThanOrEqual(60);

        const runStep = readJobSteps(RELEASE_TEXT, 'test').find((s) => s.name === 'Run unit tests');
        expect(runStep, 'test shard job must have a "Run unit tests" step').toBeDefined();
        const body = runStep.body.join('\n');
        expect(body).toMatch(/SHARD_PACKAGES:\s*\$\{\{ matrix\.shard\.packages \}\}/);
        expect(body).toMatch(/read -ra PKGS <<< "\$SHARD_PACKAGES"/);
        expect(body).toMatch(/FILTER_ARGS\[@\]\} -eq 0/);
        expect(body).toMatch(/exit 1/);
        expect(body).toMatch(/set -o pipefail/);
        expect(body).toMatch(/--continue --concurrency=2/);

        const stepNames = readJobSteps(RELEASE_TEXT, 'test').map((s) => s.name);
        expect(stepNames).toContain('Download generated host artifacts');
        expect(stepNames).toContain('Restore generated host artifacts');
        expect(stepNames.indexOf('Restore generated host artifacts')).toBeLessThan(stepNames.indexOf('Run unit tests'));
        expect(stepNames).toContain('Assert the Redis-gated suites really ran');
        expect(testBlock).toMatch(/image:\s*redis:7-alpine/);
    });

    // "Re-run failed jobs" repeats only the failed shards. The gate needs every planned shard's
    // receipt, so a name tied to the attempt would lose the ones that passed the first time.
    it('keeps shard receipts readable after "Re-run failed jobs"', () => {
        const upload = readJobSteps(RELEASE_TEXT, 'test').find((s) => s.name === 'Upload unit-test shard receipt');
        const download = readJobSteps(RELEASE_TEXT, 'unit-tests').find((s) => s.name === 'Download unit-test shard receipts');
        expect(upload, 'test must upload a shard receipt').toBeDefined();
        expect(download, 'unit-tests must download the shard receipts').toBeDefined();

        const uploadBody = upload.body.join('\n');
        const name = /^ {10}name:\s*(.+?)\s*$/m.exec(uploadBody)?.[1];
        const pattern = /^ {10}pattern:\s*(.+?)\s*$/m.exec(download.body.join('\n'))?.[1];
        expect(name).toBe('unit-shard-receipt-${{ github.run_id }}-${{ matrix.shard.index }}');
        expect(pattern).toBe('unit-shard-receipt-${{ github.run_id }}-*');
        // A re-run shard uploads under the same name, so it must replace its failed receipt.
        expect(uploadBody).toMatch(/^ {10}overwrite:\s*true$/m);
    });

    it('builds MJExplorer and mj_angular_elements_demo in parallel with unit shards', () => {
        const explorerBlock = readJobBlock(RELEASE_TEXT, 'explorer-build');
        expect(readJobNeeds(RELEASE_TEXT, 'explorer-build')).toEqual(['build']);
        expect(explorerBlock).toMatch(/--filter=mj_explorer/);
        expect(explorerBlock).toMatch(/--filter=mj_angular_elements_demo/);
        const stepNames = readJobSteps(RELEASE_TEXT, 'explorer-build').map((s) => s.name);
        expect(stepNames).toContain('Download generated host artifacts');
        expect(stepNames).toContain('Restore generated host artifacts');
        expect(stepNames.indexOf('Restore generated host artifacts')).toBeLessThan(stepNames.indexOf('Build MJExplorer'));
        // Restore-only: never writes shared caches from release-test.
        expect(explorerBlock).not.toMatch(/uses:\s*actions\/cache\/save@/);
    });

    it('cleans up the run-scoped handoff cache and grants actions: write from publish.yml', () => {
        const cleanupBlock = readJobBlock(RELEASE_TEXT, 'cleanup');
        expect(readJobNeeds(RELEASE_TEXT, 'cleanup')).toEqual(['build', 'test', 'explorer-build', 'unit-tests']);
        expect(cleanupBlock).toMatch(/if:\s*always\(\) && needs\.build\.result != 'skipped'/);
        expect(cleanupBlock).toMatch(/actions:\s*write/);
        expect(cleanupBlock).toMatch(/CACHE_KEY:\s*turbo-run-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);

        const releaseValidationBlock = readJobBlock(PUBLISH_TEXT, 'release-validation');
        expect(releaseValidationBlock).toMatch(/contents:\s*read/);
        expect(releaseValidationBlock).toMatch(/actions:\s*write/);
        expect(releaseValidationBlock).toMatch(/secrets:\s*inherit/);
    });
});
