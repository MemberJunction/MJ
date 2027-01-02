import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWorkflow, readJobNames, readJobNeeds, readJobSteps } from './lib/workflow.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Pins the SHAPE of the sharded Unit Tests workflow (introduced 2026-08-24, replacing one
// ~55-minute job with build → N shards → gate).
//
// Every assertion here covers a failure mode that is INVISIBLE on the PR page: a workflow can
// be perfectly valid YAML, run to completion, and report a green "Run unit tests" check while
// having tested nothing. Those are precisely the regressions a human reviewer cannot catch by
// reading a diff, so they are pinned mechanically.

const WORKFLOW_TEXT = readWorkflow();

/** The lanes whose outcome the gate must consume. */
// `changes` is a lane too: when it fails, build/test/esm-guard skip, and only its own result
// keeps the gate from reading those skips as a pass.
const LANES = ['changes', 'guards', 'build', 'test', 'esm-guard', 'explorer-build'];

describe('test.yml — job graph', () => {
    const jobs = readJobNames();

    it('declares the expected lanes', () => {
        for (const lane of [...LANES, 'unit-tests', 'cleanup', 'coverage']) {
            expect(jobs, `job "${lane}"`).toContain(lane);
        }
    });

    // THE critical invariant. `unit-tests` is the single check a human (or a future branch
    // protection rule) reads. It runs `if: always()`, so if a lane is missing from `needs:` the
    // gate simply never sees that lane's result and reports green while the lane is red.
    // Adding a lane without adding it here is a silent loss of coverage.
    it('the gate consumes EVERY lane result', () => {
        const needs = readJobNeeds('unit-tests');
        for (const lane of LANES) {
            expect(needs, `"unit-tests" must declare needs: ${lane}`).toContain(lane);
        }
    });

    it.each([
        ['skipped', 'skipped', 'skipped', 'skipped', 'false', 0],
        ['success', 'skipped', 'success', 'skipped', 'false', 0],
        ['success', 'success', 'success', 'skipped', 'false', 0],
        ['success', 'success', 'success', 'success', 'true', 0],
        ['success', 'success', 'success', 'skipped', 'true', 1],
        ['success', 'success', 'success', 'failure', 'true', 1],
        ['success', 'success', 'skipped', 'skipped', 'false', 1],
        ['success', 'skipped', 'failure', 'skipped', 'false', 1],
        ['success', 'success', 'cancelled', 'skipped', 'false', 1],
        ['success', 'failure', 'success', 'skipped', 'false', 1],
        ['failure', 'skipped', 'skipped', 'skipped', 'true', 1],
    ])('checks the verdict for build %s, shards %s, ESM %s and explorer %s (expected=%s)', (build, test, esm, explorer, exp, expected) => {
        const step = readJobSteps('unit-tests').find((s) => s.name === 'Collect lane results');
        const script = step.body.slice(step.body.indexOf('        run: |') + 1).join('\n');
        const lanes = { build: { result: build }, test: { result: test }, 'esm-guard': { result: esm }, 'explorer-build': { result: explorer } };
        const dir = mkdtempSync(join(tmpdir(), 'unit-verdict-'));
        try {
            const output = join(dir, 'result');
            const res = spawnSync('bash', ['-e', '-c', script], {
                encoding: 'utf8',
                env: { ...process.env, GITHUB_OUTPUT: output, LANES: JSON.stringify(lanes), EXPLORER_EXPECTED: exp },
            });
            expect(res.status, res.stderr).toBe(expected);
            expect(readFileSync(output, 'utf8').trim()).toBe('failed=' + (expected === 1));
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('the gate keeps the check name humans and branch protection look for', () => {
        // Renaming this breaks any required-status-check rule pointing at it, and quietly:
        // a rule naming a check that no longer exists blocks nothing.
        expect(WORKFLOW_TEXT).toMatch(/^ {4}name: Run unit tests$/m);
    });

    it('the gate runs even when a lane failed or was skipped', () => {
        // Without `if: always()` the gate inherits success() and is SKIPPED when a lane fails —
        // and a skipped required check reads as "not applicable", not as "failed".
        const gateBlock = WORKFLOW_TEXT.split(/^ {2}unit-tests:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(gateBlock).toMatch(/if: always\(\)/);
    });

    it('the shards depend on the build that produces their dist/', () => {
        expect(readJobNeeds('test')).toContain('build');
        expect(readJobNeeds('esm-guard')).toContain('build');
        expect(readJobNeeds('explorer-build')).toContain('build');
    });

    it('the cleanup job cannot be skipped by a failing lane', () => {
        // A run-scoped multi-GB cache entry that is never deleted evicts the `next` turbo seed
        // every PR restores from, so cleanup must run on failure and cancellation too.
        const cleanupBlock = WORKFLOW_TEXT.split(/^ {2}cleanup:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(cleanupBlock).toMatch(/if: always\(\)/);
    });

    it('the cleanup job runs whenever build ran, since build is what saves the run cache', () => {
        // cleanup skips only when build was skipped (nothing was saved). If it stopped depending
        // on build, `needs.build.result` would be empty and it would never run at all.
        expect(readJobNeeds('cleanup')).toContain('build');
        const cleanupBlock = WORKFLOW_TEXT.split(/^ {2}cleanup:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(cleanupBlock).toMatch(/if: always\(\) && needs\.build\.result != 'skipped'/);
    });
});

describe('test.yml — shard fan-out', () => {
    it('drives the matrix from the planner output rather than a hardcoded list', () => {
        expect(WORKFLOW_TEXT).toMatch(/shard: \$\{\{ fromJSON\(needs\.build\.outputs\.shards\) \}\}/);
    });

    it('skips the matrix when no package in scope has tests, instead of expanding an empty matrix', () => {
        expect(WORKFLOW_TEXT).toMatch(/if: needs\.build\.outputs\.has_tests == 'true'/);
    });

    // One shard failing must not cancel the others: a red PR should list every failing package
    // in one run, not just whichever shard tripped first — otherwise fixing a PR becomes a
    // serial hunt, one CI round-trip per broken package.
    it('does not fail-fast across shards', () => {
        const testBlock = WORKFLOW_TEXT.split(/^ {2}test:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(testBlock).toMatch(/fail-fast: false/);
    });

    // A shard that receives no packages would run `turbo run test` with no filter and execute
    // the ENTIRE suite — six times over. The planner never emits an empty shard; the workflow
    // refuses to proceed if one ever reaches it.
    it('refuses to run a shard with an empty package list', () => {
        const steps = readJobSteps('test');
        const runStep = steps.find((s) => s.name === 'Run unit tests');
        expect(runStep, 'the shard job must have a "Run unit tests" step').toBeDefined();
        const body = runStep.body.join('\n');
        expect(body).toMatch(/FILTER_ARGS\[@\]\} -eq 0/);
        expect(body).toMatch(/exit 1/);
    });

    // Package names must reach turbo through the environment, never by string-interpolating a
    // matrix value into a shell script.
    it('passes shard packages via env, not shell interpolation', () => {
        const steps = readJobSteps('test');
        const runStep = steps.find((s) => s.name === 'Run unit tests');
        const body = runStep.body.join('\n');
        expect(body).toMatch(/SHARD_PACKAGES: \$\{\{ matrix\.shard\.packages \}\}/);
        expect(body).toMatch(/read -ra PKGS <<< "\$SHARD_PACKAGES"/);
    });
});

describe('test.yml — jobs get the dependencies their scripts need', () => {
    // The DOM ratchets parse component surfaces with the real TypeScript compiler
    // (scripts/lib/component-surface.mjs imports `typescript`), so the guards job needs
    // node_modules even though it needs no dist/. Shipping it without an install failed both
    // ratchets in under a second with ERR_MODULE_NOT_FOUND — a failure that looks like a
    // ratchet violation, not like a missing dependency.
    it('the guards job installs dependencies', () => {
        const steps = readWorkflow().split(/^ {2}guards:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(steps).toMatch(/uses: \.\/\.github\/actions\/mj-setup/);
    });

    // Every job that runs turbo must install first, or `npx turbo` silently fetches a
    // DIFFERENT turbo version from the registry and computes different hashes — every cache
    // entry the build job wrote would miss.
    it('every turbo-running job installs first', () => {
        for (const job of ['build', 'test', 'esm-guard', 'explorer-build', 'coverage']) {
            const block = readWorkflow().split(new RegExp(`^ {2}${job}:$`, 'm'))[1].split(/^ {2}[a-z-]+:$/m)[0];
            expect(block, `job "${job}"`).toMatch(/uses: \.\/\.github\/actions\/mj-setup/);
        }
    });
});

describe('test.yml — the ESM guard mirrors the build job', () => {
    // `pnpm run build` is `turbo build --filter="@memberjunction*"` plus a postbuild adding
    // mj_api and mj_codegen_api. A bare `turbo run build` is a DIFFERENT set in both
    // directions: it adds mj_explorer (a real Angular compile, guaranteed cache miss, in the
    // job meant to do no work) and — if narrowed the other way — would drop mj_api, which is
    // `type: module` and therefore part of the sweep. Either way the divergence is invisible:
    // the job just gets slower, or quietly checks fewer packages.
    it('uses the same full-suite build command as the build job', () => {
        const guardBuild = readJobSteps('esm-guard').find((s) => s.name === 'Materialize dist/ from the build cache');
        expect(guardBuild, 'the esm-guard job must materialize dist/').toBeDefined();
        const body = guardBuild.body.join('\n');
        const buildStep = readJobSteps('build').find((s) => s.name === 'Build');
        const buildBody = buildStep.body.join('\n');

        // Both branches identical: filtered path and full path.
        const filtered = /read -ra FILTERS <<< "\$TURBO_FILTER"\n\s+npx turbo run build --log-order=stream "\$\{FILTERS\[@\]\}" --filter='!mj_explorer' --filter='!mj_angular_elements_demo'/;
        expect(body).toMatch(filtered);
        expect(buildBody).toMatch(filtered);
        expect(body).toMatch(/^\s*pnpm run build$/m);
        expect(buildBody).toMatch(/^\s*pnpm run build$/m);
        // The specific regression: an unfiltered turbo build is not the root build script.
        expect(body).not.toMatch(/npx turbo run build --log-order=stream\s*$/m);
    });

    it('checks specs in ESM after materialization on every event', () => {
        const build = readJobSteps('build').find((s) => s.name === 'Build').body.join('\n');
        const steps = readJobSteps('esm-guard');
        const check = steps.find((s) => s.name === 'Type-check affected tests').body.join('\n');
        const full = steps.find((s) => s.name === 'Type-check all tests').body.join('\n');
        expect(build).not.toContain('test:types');
        expect(full).toMatch(/^        if: needs.build.outputs.turbo_filter == ''$/m);
        expect(full).toMatch(/^        run: npx turbo run test:types --filter="@memberjunction\*" --summarize$/m);
        expect(full).not.toContain('continue-on-error');
        expect(steps.findIndex((s) => s.name === 'Type-check all tests')).toBeGreaterThan(
            steps.findIndex((s) => s.name === 'Materialize dist/ from the build cache')
        );
        expect(check).toContain("if: needs.build.outputs.turbo_filter != ''");
        expect(check).toContain('TURBO_FILTER: ${{ needs.build.outputs.turbo_filter }}');
        expect(check).toMatch(/read -ra FILTERS <<< "\$TURBO_FILTER"\n\s+npx turbo run test:types "\$\{FILTERS\[@\]\}" --filter='!mj_explorer' --filter='!mj_angular_elements_demo'$/m);
        expect(check).not.toContain('continue-on-error');
        expect(readJobNeeds('esm-guard')).toEqual(['changes', 'build']);
        expect(readJobNeeds('unit-tests')).toContain('esm-guard');
    });

    it('publishes only current spec checks and extra dependencies from successful next checks', () => {
        const steps = readJobSteps('esm-guard');
        const body = name => steps.find(s => s.name === name).body.join('\n');
        const collect = body('Collect current spec check entries');
        const save = body('Save next spec check cache');
        expect(collect).toContain("if: (github.event_name == 'push' || github.event_name == 'schedule') && github.ref_name == 'next'");
        expect(save).toContain("if: steps.type_seed.outcome == 'success'");
        for (const step of [save, body('Restore next spec check cache')]) {
            expect(step).toContain('path: .turbo/type-seed');
            expect(step).toContain('key: turbo-types-v1-${{ runner.os }}-${{ github.sha }}');
        }
        expect(body('Restore next spec check cache')).toContain('restore-keys:');
        expect(body('Merge cached spec checks')).toContain("if: steps.restore_types.outcome == 'success'");
        expect(body('Restore next spec check cache')).toContain('continue-on-error: true');
        expect(collect).toContain("steps.merge_types.outcome == 'success'");
        expect(WORKFLOW_TEXT).toContain('"turbo-types-v1-Linux-"');

        const dir = mkdtempSync(join(tmpdir(), 'spec-seed-'));
        try {
            const run = script => {
                const result = spawnSync('bash', ['-e', '-c', script.split('run: |')[1]], {
                    cwd: dir, env: { ...process.env, RUNNER_TEMP: dir }, encoding: 'utf8',
                });
                expect(result.status, result.stderr).toBe(0);
            };
            const [base, warm, extra, stale, fresh] = ['1', '2', '3', '4', '5'].map(c => c.repeat(16));
            const files = hash => [hash + '.tar.zst', hash + '-meta.json'];
            function put(folder, hash) {
                const path = join(dir, '.turbo', folder);
                mkdirSync(path, { recursive: true });
                for (const file of files(hash)) writeFileSync(join(path, file), hash);
            }
            put('cache', base);
            for (const hash of [warm, extra, stale]) put('type-seed', hash);
            run(body('Merge cached spec checks'));
            put('cache', fresh);
            const tasks = [base, warm, extra, fresh].map(hash => ({
                hash, task: [warm, fresh].includes(hash) ? 'test:types' : 'build',
            }));
            mkdirSync(join(dir, '.turbo/runs'));
            writeFileSync(join(dir, '.turbo/runs/check.json'), JSON.stringify({ tasks }));
            run(collect);
            expect(readdirSync(join(dir, '.turbo/type-seed')).sort()).toEqual([warm, extra, fresh].flatMap(files).sort());
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('test.yml — generated host artifacts reach the shards', () => {
    // The turbo cache carries declared task OUTPUTS (dist/, build/), never files a build writes
    // back into the SOURCE tree. Two class-registration manifests are gitignored host artifacts
    // written by the root postbuild, so a shard — a fresh runner restoring only the cache —
    // does not have them, and mj_api#test dies with ERR_MODULE_NOT_FOUND on its own manifest.
    // The old single job never hit this because it built and tested in one workspace.
    const HOST_ARTIFACTS = [
        'packages/MJAPI/src/generated',
        'packages/MJExplorer/src/app/generated',
    ];

    it('the build job packages and uploads them', () => {
        const pack = readJobSteps('build').find((s) => s.name === 'Package generated host artifacts for the shards');
        expect(pack, 'build must package the generated host artifacts').toBeDefined();
        for (const p of HOST_ARTIFACTS) {
            expect(pack.body.join('\n'), `must package ${p}`).toContain(p);
        }
        const upload = readJobSteps('build').find((s) => s.name === 'Upload generated host artifacts');
        expect(upload).toBeDefined();
        // A missing manifest must fail in the build job, not six jobs later inside one shard.
        expect(upload.body.join('\n')).toMatch(/if-no-files-found: error/);
    });

    it('every shard downloads and unpacks them before running tests', () => {
        const steps = readJobSteps('test');
        const names = steps.map((s) => s.name);
        expect(names).toContain('Download generated host artifacts');
        expect(names).toContain('Restore generated host artifacts');
        // Order matters: unpack must precede the tests that import them.
        expect(names.indexOf('Restore generated host artifacts')).toBeLessThan(names.indexOf('Run unit tests'));
    });

    it('a shard reports what it restored', () => {
        const restore = readJobSteps('test').find((s) => s.name === 'Restore generated host artifacts');
        const body = restore.body.join('\n');
        for (const p of HOST_ARTIFACTS) {
            expect(body, `must report on ${p}`).toContain(p);
        }
        expect(body).toMatch(/Generated host artifacts restored/);
    });

    // Only `pnpm run build` (the full-suite path) runs the root postbuild that writes these;
    // `npx turbo run build --filter=...` does not. Hard-coding the tar paths would therefore
    // break EVERY filtered PR on a missing directory — the same full-path-only blind spot that
    // hid the original bug, just inverted.
    it('tolerates the filtered path having produced no manifests', () => {
        const pack = readJobSteps('build').find((s) => s.name === 'Package generated host artifacts for the shards');
        const body = pack.body.join('\n');
        expect(body).toMatch(/if \[ -d "\$d" \]/);
        expect(body).toMatch(/--files-from \/dev\/null/);
    });
});

describe('test.yml — checkout cost', () => {
    /** The `with:` block of each checkout step in a job. */
    const checkoutsOf = (job) =>
        WORKFLOW_TEXT.split(new RegExp(`^ {2}${job}:$`, 'm'))[1]
            .split(/^ {2}[a-z-]+:$/m)[0]
            .split(/uses: actions\/checkout@\S+/)
            .slice(1)
            .map((block) => block.split(/\n {6}- /)[0]);

    // A full-history checkout downloads every version of every file unless it is blobless.
    it('every full-history checkout uses a blobless partial clone', () => {
        const checkouts = WORKFLOW_TEXT.split(/uses: actions\/checkout@\S+/).slice(1).map((block) => block.split(/\n {6}- /)[0]);
        expect(checkouts.length).toBeGreaterThanOrEqual(5);
        const fullHistory = checkouts.filter((c) => /fetch-depth: 0/.test(c));
        expect(fullHistory).toHaveLength(1);
        expect(checkoutsOf('guards')[0]).toContain('fetch-depth: 0');
        expect(checkoutsOf('esm-guard')[0]).toContain("fetch-depth: ${{ github.event_name == 'pull_request' && 2 || 1 }}");
        for (const [i, withBlock] of fullHistory.entries()) {
            expect(withBlock, `full-history checkout #${i + 1} must set filter: blob:none`).toMatch(/filter: blob:none/);
        }
    });

    it.each([
        ['merge refreshed head', 'packages/MJServer/test.ts', 'tested_base=refreshed\nrelevant=true'],
        ['merge refreshed head', 'packages/MJExplorer/src/app.ts', 'tested_base=refreshed\nrelevant=true'],
        ['merge refreshed head', 'README.md', 'tested_base=refreshed\nrelevant=false'],
        ['merge refreshed other', 'README.md', 'relevant=true'],
        ['merge refreshed head extra', 'README.md', 'relevant=true'],
        ['merge refreshed', 'README.md', 'relevant=true'],
        ['other refreshed head', 'README.md', 'relevant=true'],
        ['merge refreshed head', '', 'relevant=true'],
    ])('verifies the tested merge before narrowing scope (%s, %s)', (parents, path, expected) => {
        const step = readJobSteps('changes').find((s) => s.name === 'Check changed paths');
        const script = step.body.slice(step.body.indexOf('        run: |') + 1)
            .filter((line) => line.startsWith('          ')).map((line) => line.slice(10)).join('\n');
        const dir = mkdtempSync(join(tmpdir(), 'mj-changes-'));
        try {
            const output = join(dir, 'out');
            const git = `git() {
                if [[ "$1" == rev-list ]]; then echo "$PARENTS"; return; fi
                [[ "$*" == 'diff --name-only --no-renames refreshed HEAD' && -n "$CHANGED_PATH" ]] || return 1
                echo "$CHANGED_PATH"
            }`;
            const res = spawnSync('bash', ['-e', '-c', git + '\n' + script], {
                encoding: 'utf8',
                env: { ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: output, GITHUB_SHA: 'merge', PR_HEAD_SHA: 'head',
                    EVENT_NAME: 'pull_request', PARENTS: parents, CHANGED_PATH: path },
            });
            expect(res.status, res.stderr).toBe(0);
            expect(readFileSync(output, 'utf8').trim()).toBe(expected);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('the build fetches the merge parents only for PRs and checks the verified merge base', () => {
        const [checkout] = checkoutsOf('build');
        expect(checkout).toContain("fetch-depth: ${{ github.event_name == 'pull_request' && 2 || 1 }}");
        expect(checkout).not.toMatch(/filter:/);
        const scope = readJobSteps('build').find((s) => s.name === 'Determine test scope').body.join('\n');
        expect(scope).toContain('PR_BASE_SHA: ${{ needs.changes.outputs.tested_base }}');
        expect(scope).toContain('git rev-parse --verify HEAD^1');
        expect(scope).not.toContain('git fetch');
    });

    // A one-commit checkout needs every file of that commit. With a blobless filter the files
    // arrive in a second, slower download during `git checkout`.
    it('a one-commit checkout of the whole tree does not use a blobless filter', () => {
        for (const job of ['test', 'coverage']) {
            const checkouts = checkoutsOf(job);
            expect(checkouts, `job "${job}"`).toHaveLength(1);
            expect(checkouts[0], `job "${job}"`).not.toMatch(/fetch-depth: 0/);
            expect(checkouts[0], `job "${job}"`).not.toMatch(/filter:/);
        }
    });

    // These jobs read only files under .github/, so they do not download the rest of the tree.
    it('the jobs that read only .github/ use a sparse checkout', () => {
        for (const job of ['changes', 'unit-tests']) {
            const checkouts = checkoutsOf(job);
            expect(checkouts, `job "${job}"`).toHaveLength(1);
            expect(checkouts[0], `job "${job}"`).toMatch(/sparse-checkout: \.github\n/);
        }
    });

    // Rename detection reads file contents, which a sparse blobless clone must download.
    it('the change detection diff does not detect renames', () => {
        const filter = readJobSteps('changes').find((s) => s.name === 'Check changed paths');
        expect(filter.body.join('\n')).toMatch(/git diff --name-only --no-renames /);
    });
});

describe('pnpm store cache', () => {
    const SETUP = readFileSync(join(REPO_ROOT, '.github/actions/mj-setup/action.yml'), 'utf8');

    // setup-node saves its pnpm cache under a key that any job can write first. A job that
    // does not install saved a near-empty store there, and every later job then got an exact
    // hit and downloaded all packages again.
    it('mj-setup does not use the setup-node pnpm cache', () => {
        expect(SETUP).not.toMatch(/^\s*cache: '?pnpm'?\s*$/m);
    });

    it('mj-setup restores and saves the pnpm store under its own key', () => {
        expect(SETUP).toMatch(/uses: actions\/cache\/restore@/);
        expect(SETUP).toMatch(/uses: actions\/cache\/save@/);
        expect(SETUP).toMatch(/key: pnpm-store-v1-/);
    });

    it('a job that resolves the lockfile without an install does not write a pnpm cache', () => {
        const integration = readFileSync(join(REPO_ROOT, '.github/workflows/integration.yml'), 'utf8');
        const preflight = integration.split(/^ {2}preflight:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(preflight).toMatch(/--lockfile-only/);
        expect(preflight).not.toMatch(/cache: '?pnpm'?/);
    });

    it('a job that runs a filtered pnpm install does not write the shared setup-node pnpm cache', () => {
        const integration = readFileSync(join(REPO_ROOT, '.github/workflows/integration.yml'), 'utf8');
        const sidecar = integration.split(/^ {2}ps-sidecar-pytest:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
        expect(sidecar).toMatch(/--filter /);
        expect(sidecar).not.toMatch(/cache: '?pnpm'?/);
    });
});

describe('test.yml — failed-job re-run cache fallback', () => {
    it('shard, esm-guard and explorer-build cache restores fall back to attempt 1 and next build seed', () => {
        for (const job of ['test', 'esm-guard', 'explorer-build']) {
            const step = readJobSteps(job).find((s) => s.name === "Restore the build job's turbo cache");
            expect(step, `${job} must restore the build handoff cache`).toBeDefined();
            const body = step.body.join('\n');
            expect(body).toMatch(/restore-keys:/);
            expect(body).toMatch(/turbo-run-\$\{\{\s*github\.run_id\s*\}\}-/);
            expect(body).toMatch(/turbo-v1-\$\{\{\s*runner\.os\s*\}\}-/);
        }
    });

    it('cleanup deletes the run-scoped cache on red runs and leaves the shared seed alone', () => {
        const delStep = readJobSteps('cleanup').find((s) => s.name === 'Delete the run-scoped turbo cache');
        expect(delStep).toBeDefined();
        expect(delStep.body.join('\n')).toMatch(/^ +if: needs.build.outputs.handoff == ''$/m);
        expect(delStep.body.join('\n')).toContain('CACHE_KEY: turbo-run-');
    });
});

describe('integration.yml — CodeGen idempotency skips duplicate warm-twice', () => {
    it('passes --skip-warm to --stage single-column after --stage warm-twice', () => {
        const integration = readFileSync(join(REPO_ROOT, '.github/workflows/integration.yml'), 'utf8');
        const lines = integration.split('\n').filter((l) => /codegen-idempotency-check\.mjs\s+--stage\s+single-column/.test(l));
        expect(lines.length).toBeGreaterThanOrEqual(2);
        for (const line of lines) {
            expect(line).toMatch(/--skip-warm\b/);
        }
    });
});

describe('test.yml — backstop integrity', () => {
    // The backstop exists because MJ's @RegisterClass/ClassFactory wiring couples packages at
    // runtime with no package.json edge for turbo to see. If a push/nightly run were ever
    // filtered, that coverage would vanish silently.
    it('runs the FULL suite on push and schedule', () => {
        const steps = readJobSteps('build');
        const scope = steps.find((s) => s.name === 'Determine test scope');
        const body = scope.body.join('\n');
        // The filter is only ever set inside the pull_request branch.
        expect(body).toMatch(/if \[ "\$\{\{ github\.event_name \}\}" = "pull_request" \]/);
        expect(body).toMatch(/FULL suite \(backstop\)/);
    });

    it.each([
        ['pull_request', 'base', 0, ' --changed-since base'],
        ['pull_request', 'base', 1, ''],   // guard itself changed
        ['pull_request', 'base', 128, ''], // diff failure
        ['pull_request', 'other', 0, ''],
        ['pull_request', '', 0, ''],
        ['push', 'base', 0, ''],
        ['schedule', 'base', 0, ''],
    ])('scopes ESM only for a verified PR with unchanged guard (%s, %s, %s)', (event, base, diffExit, scope) => {
        const { body } = readJobSteps('esm-guard').find((s) => s.name === 'Native-ESM import guard');
        expect(body.join('\n')).toContain('TESTED_BASE: ${{ needs.changes.outputs.tested_base }}');
        const script = body.slice(body.indexOf('        run: |') + 1)
            .filter((line) => line.startsWith('          ')).map((line) => line.slice(10))
            .join('\n').replaceAll('${{ github.event_name }}', event);
        const stubs = `
            git() {
                case "$*" in
                    'rev-parse --verify HEAD^1') echo base ;;
                    'diff --quiet --no-renames base HEAD -- .github/scripts/check-esm-imports.mjs') return "$DIFF_EXIT" ;;
                    *) return 125 ;;
                esac
            }
            node() { echo "$*"; return 17; }
        `;
        const res = spawnSync('bash', ['-e', '-c', stubs + script], {
            encoding: 'utf8', env: { ...process.env, TESTED_BASE: base, DIFF_EXIT: String(diffExit) },
        });
        expect(res.stdout.trim()).toBe('.github/scripts/check-esm-imports.mjs packages' + scope);
        expect(res.status, res.stderr).toBe(17); // the guard's failure still fails the job
    });

    it('still files and resolves the backstop alarm', () => {
        const steps = readJobSteps('unit-tests');
        const names = steps.map((s) => s.name);
        expect(names).toContain('Alert on backstop failure');
        expect(names).toContain('Resolve backstop alarm on green');
    });
});

describe('test.yml — intra-package sharding & read-only next test cache seed (Option A)', () => {
    it('passes --split-above to plan-test-shards and passes splitPackages via env', () => {
        const planStep = readJobSteps('build').find((s) => s.name === 'Plan test shards');
        expect(planStep).toBeDefined();
        expect(planStep.body.join('\n')).toMatch(/--split-above=\d+/);

        const runStep = readJobSteps('test').find((s) => s.name === 'Run unit tests');
        expect(runStep).toBeDefined();
        const body = runStep.body.join('\n');
        expect(body).toMatch(/SHARD_SPLIT_PACKAGES: \$\{\{ matrix\.shard\.splitPackages \|\| '' \}\}/);
        expect(body).toMatch(/npx turbo run test --continue --only --filter="\$pkg" -- --shard="\$shard_arg"/);
    });

    it('allows conditional expansion only for affected PRs and preserves Turbo filter arguments', () => {
        const plan = readJobSteps('build').find((s) => s.name === 'Plan test shards');
        expect(plan.body.join('\n')).toContain("COLD_PR: ${{ github.event_name == 'pull_request' && steps.scope.outputs.is_full_suite == 'true' }}");
        const start = plan.body.indexOf('        run: |');
        expect(start).toBeGreaterThan(-1);
        const shell = plan.body.slice(start + 1).filter((line) => line.startsWith('          ')).join('\n');
        for (const [cold, filter] of [['true', ''], ['false', ''], ['false', '--filter=...[abc123]'], ['false', '--filter=...[abc123] --filter=@memberjunction/ai-agents']]) {
            const result = spawnSync('bash', ['-e', '-c', `node() { printf '%s\\n' "$@"; }\n${shell}`], {
                encoding: 'utf8',
                env: { ...process.env, RUNNER_TEMP: '/tmp/runner', COLD_PR: cold, COLD_PR_SHARDS: '18', SHARD_COUNT: '8', TURBO_FILTER: filter },
            });
            expect(result.status, result.stderr).toBe(0);
            const args = result.stdout.trim().split('\n');
            expect(args).toContain('--restored-builds=/tmp/runner/restored-builds.txt');
            expect(args).toContain('--shards=8');
            expect(args).toContain(`--turbo-args=${filter}`);
            expect(args.filter((arg) => arg.startsWith('--broad-if-cold='))).toEqual(filter ? ['--broad-if-cold=18'] : []);
            expect(args.filter((arg) => arg.startsWith('--broad-shards='))).toEqual(cold === 'true' ? ['--broad-shards=18'] : []);
        }
    });

    it('a split package builds its graph without pass-through args before running only its own test task', () => {
        // turbo hashes `-- --shard=j/k` into every task of the run, so without the separate build
        // and `--only` every dependency build of a split package misses the cache and recompiles.
        const body = readJobSteps('test').find((s) => s.name === 'Run unit tests').body.join('\n');
        const build = body.indexOf('npx turbo run build --filter="$pkg"');
        const test = body.indexOf('npx turbo run test --continue --only --filter="$pkg"');
        expect(build).toBeGreaterThan(-1);
        expect(test).toBeGreaterThan(build);
        expect(body.slice(build, test)).not.toMatch(/--shard/);
    });

    function runSplitStep(env) {
        const body = readJobSteps('test').find((s) => s.name === 'Run unit tests').body;
        expect(body.join('\n')).toContain("SHARD_SPLIT_BUILDS: ${{ matrix.shard.splitBuildPackages || '' }}");
        const start = body.indexOf('        run: |');
        expect(start).toBeGreaterThan(-1);
        const dir = mkdtempSync(join(tmpdir(), 'mj-split-'));
        try {
            const script = body.slice(start + 1).filter((line) => line.startsWith('          ')).join('\n')
                .replaceAll('/tmp/shard-test.log', join(dir, 'test.log'))
                .replaceAll('${{ matrix.shard.index }}', '4').replaceAll('${{ matrix.shard.total }}', '16');
            return spawnSync('bash', ['-e', '-c', `
                nproc() { echo "$CPUS"; }
                npx() { echo "$*"; [[ "$*" != *--filter=@mj/fail* ]]; }
                ${script}`], {
                encoding: 'utf8',
                env: { ...process.env, SHARD_PACKAGES: '', SHARD_SPLIT_BUILDS: '', COLLECT_TIMINGS: 'false', ...env },
            });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }

    it('materializes test-only builds for a standalone split and never passes their filters to Vitest', () => {
        for (const builds of ['', '@mj/extra,@mj/other', '@mj/fail']) {
            const result = runSplitStep({ SHARD_SPLIT_PACKAGES: '@mj/app:2/2', SHARD_SPLIT_BUILDS: builds });
            const extra = builds.split(',').filter(Boolean).map((p) => ' --filter=' + p).join('');
            const expected = [`turbo run build --filter=@mj/app${extra}`];
            if (builds !== '@mj/fail') expected.push('turbo run test --continue --only --filter=@mj/app -- --shard=2/2');
            expect(result.status, result.stderr).toBe(builds === '@mj/fail' ? 1 : 0);
            expect(result.stdout.split('\n').filter((line) => line.startsWith('turbo '))).toEqual(expected);
        }
    });

    it('runs the assigned half after a whole suite fails and keeps the shard red', () => {
        const result = runSplitStep({
            CPUS: '4',
            SHARD_PACKAGES: '@mj/fail',
            SHARD_SPLIT_PACKAGES: '@memberjunction/ai-agents:2/2',
        });
        expect(result.status, result.stderr).toBe(1);
        expect(result.stdout).toContain('turbo run test --continue --only --filter=@memberjunction/ai-agents -- --shard=2/2 --maxWorkers=4');
    });

    it.each([2, 4, 8])('only expands AI Agents split workers within the four-worker budget on %i CPUs', (cpus) => {
        const result = runSplitStep({
            CPUS: String(cpus),
            SHARD_PACKAGES: '@mj/whole',
            SHARD_SPLIT_PACKAGES: '@memberjunction/ai-agents:1/2,@memberjunction/sql-parser:2/3',
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.split('\n').filter((line) => line.startsWith('turbo '))).toEqual([
            'turbo run test --continue --concurrency=2 --filter=@mj/whole',
            'turbo run build --filter=@memberjunction/ai-agents',
            'turbo run test --continue --only --filter=@memberjunction/ai-agents -- --shard=1/2' + (cpus >= 4 ? ' --maxWorkers=4' : ''),
            'turbo run build --filter=@memberjunction/sql-parser',
            'turbo run test --continue --only --filter=@memberjunction/sql-parser -- --shard=2/3',
        ]);
    });

    it('a red shard still runs every task it was given, then fails', () => {
        // Without --continue (and with `bash -e` exiting on the first failed pipeline) a shard
        // stopped at its first failing package, so later packages and split halves never ran.
        const body = readJobSteps('test').find((s) => s.name === 'Run unit tests').body.join('\n');
        expect(body).toMatch(/npx turbo run test --continue --concurrency=2 "\$\{FILTER_ARGS\[@\]\}" .*\|\| STATUS=1/);
        expect(body).toMatch(/--shard="\$shard_arg" .*\|\| STATUS=1/);
        expect(body).toMatch(/else\s+STATUS=1/); // a failed split-package build fails the shard too
        expect(body).toMatch(/exit "\$STATUS"/);
    });

    describe('Determine test scope computes is_full_suite / turbo_filter', () => {
        /** Run the step's real script with a stub `git` that reports `changed` as the PR diff. */
        const runScope = (eventName, changed, baseSha = '0123456789abcdef') => {
            const step = readJobSteps('build').find((s) => s.name === 'Determine test scope');
            const runAt = step.body.findIndex((l) => /^ {8}run: \|\s*$/.test(l));
            const script = step.body
                .slice(runAt + 1)
                .filter((l) => l.startsWith('          ') || l.trim() === '')
                .map((l) => l.slice(10))
                .join('\n')
                .replaceAll('${{ github.event_name }}', eventName)
                .replaceAll('${{ runner.os }}', 'Linux');
            const dir = mkdtempSync(join(tmpdir(), 'mj-scope-'));
            try {
                const git = join(dir, 'git');
                writeFileSync(
                    git,
                    `#!/usr/bin/env bash\ncase "$1" in\n  diff) printf '%s\\n' ${changed.map((c) => `'${c}'`).join(' ')} ;;\n  rev-parse) echo 0123456789abcdef ;;\nesac\n`,
                );
                chmodSync(git, 0o755);
                const output = join(dir, 'out');
                writeFileSync(output, '');
                const res = spawnSync('bash', ['-e', '-c', script], {
                    cwd: REPO_ROOT,
                    encoding: 'utf8',
                    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, PR_BASE_SHA: baseSha },
                });
                expect(res.status, res.stderr).toBe(0);
                return Object.fromEntries(
                    readFileSync(output, 'utf8')
                        .split('\n')
                        .filter(Boolean)
                        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
                );
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        };

        it('a PR touching only package files is scoped (is_full_suite=false)', () => {
            const out = runScope('pull_request', ['packages/MJCore/src/index.ts']);
            expect(out.is_full_suite).toBe('false');
            expect(out.turbo_filter).toBe('--filter=...[0123456789abcdef]');
        });

        // #8076 changed a prompt template that ai-agents tests compare with code.
        it('a PR touching repo-root data also tests the packages that read it', () => {
            const out = runScope('pull_request', ['metadata/prompts/templates/realtime/desktop-control-session-note.template.md', 'packages/DesktopApp/src/x.ts']);
            expect(out.is_full_suite).toBe('false');
            const filters = out.turbo_filter.split(' ');
            expect(filters[0]).toBe('--filter=...[0123456789abcdef]');
            expect(filters).toContain('--filter=@memberjunction/ai-agents');
            expect(filters.every((f) => f.startsWith('--filter='))).toBe(true);
        });

        it.each(['', 'different-parent'])('runs everything when the base cannot be confirmed (%s)', (base) => {
            const out = runScope('pull_request', ['packages/MJCore/src/index.ts'], base);
            expect(out.is_full_suite).toBe('true');
            expect(out.turbo_filter).toBe('');
        });

        it.each([
            'scripts/run-class-manifests.mjs',
            'packages/CodeGenLib/src/Manifest/GenerateClassRegistrationsManifest.ts',
            'packages/MJCLI/src/commands/codegen/manifest.ts',
            'vitest.shared.ts',
            'pnpm-lock.yaml',
            'turbo.json',
            'tsconfig.json',
            '.github/workflows/test.yml',
        ])(
            'a PR touching %s runs the full suite (is_full_suite=true)',
            (file) => {
                const out = runScope('pull_request', ['packages/MJCore/src/index.ts', file]);
                expect(out.is_full_suite).toBe('true');
                expect(out.turbo_filter).toBe('');
            },
        );

        it.each(['push', 'schedule', 'workflow_dispatch'])('a %s run is the full-suite backstop', (event) => {
            const out = runScope(event, []);
            expect(out.is_full_suite).toBe('true');
            expect(out.turbo_filter).toBe('');
            expect(out.test_seed_prefix).toMatch(/^turbo-test-v1-Linux-v[\d.]+-0123456789ab-$/);
        });
    });

    describe('Determine Explorer build scope queries Turbo dependency graph (fail-closed)', () => {
        const runExplorerScope = (turboFilter, stubExit, stubStdout) => {
            const step = readJobSteps('build').find((s) => s.name === 'Determine Explorer build scope');
            expect(step, 'build must have a "Determine Explorer build scope" step').toBeDefined();
            const runAt = step.body.findIndex((l) => /^ {8}run: \|\s*$/.test(l));
            const script = step.body
                .slice(runAt + 1)
                .filter((l) => l.startsWith('          ') || l.trim() === '')
                .map((l) => l.slice(10))
                .join('\n');
            const dir = mkdtempSync(join(tmpdir(), 'mj-explorer-scope-'));
            try {
                const npx = join(dir, 'npx');
                writeFileSync(
                    npx,
                    `#!/usr/bin/env bash\nprintf '%s' "$STUB_STDOUT"\nexit "$STUB_EXIT"\n`,
                );
                chmodSync(npx, 0o755);
                const output = join(dir, 'out');
                writeFileSync(output, '');
                const res = spawnSync('bash', ['-e', '-c', script], {
                    cwd: REPO_ROOT,
                    encoding: 'utf8',
                    env: {
                        ...process.env,
                        PATH: `${dir}:${process.env.PATH}`,
                        GITHUB_OUTPUT: output,
                        TURBO_FILTER: turboFilter,
                        STUB_EXIT: String(stubExit),
                        STUB_STDOUT: stubStdout,
                    },
                });
                expect(res.status, res.stderr).toBe(0);
                return Object.fromEntries(
                    readFileSync(output, 'utf8')
                        .split('\n')
                        .filter(Boolean)
                        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
                );
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        };

        it('builds both mj_explorer and mj_angular_elements_demo when TURBO_FILTER is empty (full suite / backstop)', () => {
            const out = runExplorerScope('', 99, 'must-not-run');
            expect(out.explorer).toBe('true');
            expect(out.explorer_filters).toBe('--filter=mj_explorer --filter=mj_angular_elements_demo');
        });

        it('selects both targets when a shared transitive dependency (e.g. GraphQLDataProvider) is affected', () => {
            const dry = JSON.stringify({
                tasks: [
                    { package: '@memberjunction/graphql-dataprovider', task: 'build' },
                    { package: 'mj_explorer', task: 'build' },
                    { package: 'mj_angular_elements_demo', task: 'build' },
                ],
            });
            const out = runExplorerScope('--filter=...[abc123]', 0, dry);
            expect(out.explorer).toBe('true');
            expect(out.explorer_filters).toBe('--filter=mj_angular_elements_demo --filter=mj_explorer');
        });

        it('selects only mj_explorer when only mj_explorer is affected', () => {
            const dry = JSON.stringify({
                tasks: [
                    { package: '@memberjunction/ng-dashboards', task: 'build' },
                    { package: 'mj_explorer', task: 'build' },
                ],
            });
            const out = runExplorerScope('--filter=...[abc123]', 0, dry);
            expect(out.explorer).toBe('true');
            expect(out.explorer_filters).toBe('--filter=mj_explorer');
        });

        it('skips explorer-build when neither mj_explorer nor mj_angular_elements_demo is in the affected build graph', () => {
            const dry = JSON.stringify({
                tasks: [
                    { package: '@memberjunction/server', task: 'build' },
                    { package: 'mj_api', task: 'build' },
                ],
            });
            const out = runExplorerScope('--filter=...[abc123]', 0, dry);
            expect(out.explorer).toBe('false');
            expect(out.explorer_filters).toBe('');
        });

        it('fails closed (builds both targets) when turbo --dry=json fails', () => {
            const out = runExplorerScope('--filter=...[abc123]', 1, 'error');
            expect(out.explorer).toBe('true');
            expect(out.explorer_filters).toBe('--filter=mj_explorer --filter=mj_angular_elements_demo');
        });

        it('wires needs.build.outputs.explorer into both explorer-build and unit-tests gate', () => {
            const explorerBlock = WORKFLOW_TEXT.split(/^ {2}explorer-build:$/m)[1].split(/^ {2}[a-z-]+:$/m)[0];
            expect(explorerBlock).toMatch(/if:\s*needs\.build\.result == 'success' && needs\.build\.outputs\.explorer == 'true'/);
            const verdict = readJobSteps('unit-tests').find((s) => s.name === 'Collect lane results');
            expect(verdict.body.join('\n')).toContain("EXPLORER_EXPECTED: ${{ needs.build.outputs.explorer == 'true' }}");
        });
    });

    it('restores turbo-test-v1 read-only in scoped test shards, skips it on full-suite PR runs, and only publishes it from next backstops', () => {
        const testSteps = readJobSteps('test');
        const restoreSeed = testSteps.find((s) => s.name === 'Restore next test cache seed');
        expect(restoreSeed).toBeDefined();
        const restoreBody = restoreSeed.body.join('\n');
        expect(restoreBody).toMatch(/if:\s*github\.event_name != 'pull_request' \|\| needs\.build\.outputs\.is_full_suite != 'true'/);
        expect(restoreBody).toMatch(/uses: actions\/cache\/restore@/);
        expect(restoreBody).toMatch(/key: \$\{\{ needs\.build\.outputs\.test_seed_prefix \}\}\$\{\{ github\.sha \}\}/);

        // Test shards must NEVER directly call actions/cache/save for turbo-test-v1
        const directSave = testSteps.find((s) => /actions\/cache\/save@/.test(s.body.join('\n')));
        expect(directSave).toBeUndefined();

        // Delta upload in test shards must be gated to push/schedule on next
        const uploadDelta = testSteps.find((s) => s.name === 'Upload test cache delta for next seed');
        expect(uploadDelta).toBeDefined();
        expect(uploadDelta.body.join('\n')).toMatch(/\(github\.event_name == 'push' \|\| github\.event_name == 'schedule'\) && github\.ref_name == 'next'/);

        // Cleanup job saves turbo-test-v1 ONLY on push/schedule on next when test succeeded
        const cleanupSteps = readJobSteps('cleanup');
        const saveSeed = cleanupSteps.find((s) => s.name === 'Save next test cache seed');
        expect(saveSeed).toBeDefined();
        const saveBody = saveSeed.body.join('\n');
        expect(saveBody).toMatch(/needs\.test\.result == 'success'/);
        expect(saveBody).toMatch(/\(github\.event_name == 'push' \|\| github\.event_name == 'schedule'\) && github\.ref_name == 'next'/);
        expect(saveBody).toMatch(/key: \$\{\{ needs\.build\.outputs\.test_seed_prefix \}\}\$\{\{ github\.sha \}\}/);

        // Guards job runs the Vitest threads safety guard
        const guardSteps = readJobSteps('guards');
        expect(guardSteps.some((s) => s.name === 'Vitest threads safety guard')).toBe(true);
    });
});

describe('Area 1 CI bug fixes and cache hygiene', () => {
    it('MJExplorer removes its placeholder test script', () => {
        const explorerPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/MJExplorer/package.json'), 'utf8'));
        expect(explorerPkg.scripts?.test).toBeUndefined();
    });

    it('Guard-script unit tests runs inside job:guards rather than waiting on build in job:esm-guard', () => {
        const guardNames = readJobSteps('guards').map((s) => s.name);
        const esmNames = readJobSteps('esm-guard').map((s) => s.name);
        expect(guardNames).toContain('Guard-script unit tests');
        expect(esmNames).not.toContain('Guard-script unit tests');
    });

    it('lowers --split-above to 240 or less for scoped PR shard balance', () => {
        const planStep = readJobSteps('build').find((s) => s.name === 'Plan test shards');
        const m = planStep.body.join('\n').match(/--split-above=(\d+)/);
        expect(m).not.toBeNull();
        expect(Number(m[1])).toBeLessThanOrEqual(240);
    });

    it('mj-setup uses prefix restore-keys on pnpm-store-v1 and skips saving on pull_request', () => {
        const setup = readFileSync(join(REPO_ROOT, '.github/actions/mj-setup/action.yml'), 'utf8');
        expect(setup).toMatch(/restore-keys:\s*\|\s*\n\s*pnpm-store-v1-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-/);
        expect(setup).toMatch(/github\.event_name != 'pull_request'/);
    });

    it('no workflow uses legacy setup-node cache: pnpm', () => {
        const workflowsDir = join(REPO_ROOT, '.github/workflows');
        const offenders = [];
        for (const file of readdirSync(workflowsDir).filter((f) => f.endsWith('.yml'))) {
            const text = readFileSync(join(workflowsDir, file), 'utf8');
            if (/^\s*cache:\s*'?pnpm'?\s*$/m.test(text)) {
                offenders.push(file);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('Source guards runs package repository.url and zero-build PG R__RefreshMetadata checks on PRs', () => {
        const guardSteps = readJobSteps('guards');
        const repoUrlStep = guardSteps.find((s) => s.name === 'Package repository.url provenance guard');
        expect(repoUrlStep, 'Source guards must validate repository.url on PRs').toBeDefined();
        expect(repoUrlStep.body.join('\n')).toMatch(/\.\/\.github\/scripts\/validate-package-repository\.sh/);

        const pgSupportStep = guardSteps.find((s) => s.name === 'PG R__RefreshMetadata support objects guard');
        expect(pgSupportStep, 'Source guards must verify PG R__RefreshMetadata support objects on PRs').toBeDefined();
        expect(pgSupportStep.body.join('\n')).toMatch(/scripts\/sync-pg-metadata-support-objects\.mjs --check/);

        const changesBody = readJobSteps('changes').find((s) => s.name === 'Check changed paths').body.join('\n');
        expect(changesBody).toContain('.github/scripts/validate-package-repository.sh');
        expect(changesBody).toContain('scripts/sync-pg-metadata-support-objects.mjs');
        expect(changesBody).toContain('migrations-pg/v5/R__RefreshMetadata.pg-only.sql');
    });

    it('changes.yml runs validate-migration-filenames.sh on PRs with migrations', () => {
        const changesYml = readFileSync(join(REPO_ROOT, '.github/workflows/changes.yml'), 'utf8');
        expect(changesYml).toMatch(/\.\/\.github\/scripts\/validate-migration-filenames\.sh/);
    });
});

describe('build cache lifetime and isolation', () => {
    const steps = readJobSteps('build');
    const body = name => steps.find(s => s.name === name).body.join('\n');
    const position = name => steps.findIndex(s => s.name === name);

    it('keeps the trusted cold-test estimate separate from optional PR build hits', () => {
        const order = [
            'Restore turbo build cache', 'Snapshot next build hashes', 'Restore prior PR builds',
            'Build', 'Class-registration manifest freshness gate', 'Stage incremental PR builds',
            'Save incremental PR builds', 'Plan test shards',
        ].map(position);
        expect(order.every((p, i) => p >= 0 && (!i || order[i-1] < p))).toBe(true);
        expect(body('Restore turbo build cache')).toContain('github.event.pull_request.base.sha || github.sha');
        expect(body('Snapshot next build hashes')).toContain('restored-builds.txt');
        expect(body('Determine test scope')).toContain('(mj-setup|restore-pr-build-cache)');
        expect(body('Build')).toContain("TURBO_RUN_SUMMARY: 'true'");
        expect(body('Plan test shards')).toContain('--restored-builds="$RUNNER_TEMP/restored-builds.txt"');
        expect(body('Restore prior PR builds')).toContain("if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository");
        expect(body('Stage incremental PR builds')).toContain("if: steps.pr_build.outcome == 'success'");
        expect(body('Save incremental PR builds')).toContain("if: steps.pr_stage.outputs.save == 'true'");
        const action = readFileSync(join(REPO_ROOT, '.github/actions/restore-pr-build-cache/action.yml'), 'utf8');
        expect(action).toContain('turbo-pr-build-v1-$PR_NUMBER-$RUNNER_OS-$RUNNER_ARCH-');
        expect(action).toContain('github.event.pull_request.number');
        for (const yaml of [action, body('Save incremental PR builds')]) {
            expect(yaml).toContain('path: ${{ runner.temp }}/pr-build-cache');
            expect(yaml).not.toContain('path: .turbo/cache');
        }
    });

    it('publishes only validated next builds before planning and reuses that upload for both consumers', () => {
        expect(body('Index next build seed')).toContain("if: (github.event_name == 'push' || github.event_name == 'schedule') && github.ref_name == 'next'");
        expect(position('Index next build seed')).toBeGreaterThan(position('Class-registration manifest freshness gate'));
        expect(body('Save turbo build cache')).toContain("if: steps.seed-index.outputs.ready == 'true'");
        expect(position('Save turbo build cache')).toBeLessThan(position('Plan test shards'));
        const verify = body('Verify next build seed');
        expect(verify).toContain("if: steps.publish.outcome == 'success'");
        expect(verify).toContain('lookup-only: true');
        expect(verify).toContain('key: turbo-v1-${{ runner.os }}-${{ github.sha }}');
        expect(verify).not.toContain('restore-keys:');
        expect(body('Save next build seed index')).toContain("if: steps.verify_seed.outputs.cache-hit == 'true'");
        expect(body('Save turbo cache for the test shards')).toContain("if: steps.verify_seed.outputs.cache-hit != 'true'");
        expect(WORKFLOW_TEXT).toContain("handoff: ${{ steps.verify_seed.outputs.cache-hit == 'true' && steps.verify_seed.outputs.cache-matched-key || '' }}");
        for (const job of ['test', 'esm-guard', 'explorer-build']) {
            const restore = readJobSteps(job).find(s => s.name === "Restore the build job's turbo cache");
            expect(restore.body.join('\n')).toContain("needs.build.outputs.handoff || format('turbo-run-{0}-{1}'");
        }
    });

    it('prunes only superseded PR deltas and the oldest excess PRs in the new namespace', () => {
        const cleanup = readJobSteps('cleanup').find(s => s.name === 'Prune old turbo-v1 seed caches').body.join('\n');
        expect(cleanup).toContain("&& github.ref_name == 'next'");
        const filter = cleanup.split("--argjson keep \"$keep\" '")[1].split("' /tmp/caches.json")[0];
        const pr = (n, id) => ({ ref: `refs/pull/${n}/merge`, key: 'turbo-pr-build-v1-' + n + '-' + id,
            id, created_at: String(id), size_in_bytes: 42 });
        const caches = [pr(1, 1), pr(2, 2), pr(2, 3), pr(3, 4),
            { ...pr(4, 5), key: 'turbo-v1-Linux-next' }, { ...pr(5, 6), ref: 'refs/heads/next' }];
        const result = spawnSync('jq', ['-r', '--arg', 'p', 'turbo-pr-build-v1-', '--argjson', 'keep', '2', filter],
            { encoding: 'utf8', input: JSON.stringify([{ actions_caches: caches }]) });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim().split('\n')).toEqual(['1 42', '2 42']);
    });
});
