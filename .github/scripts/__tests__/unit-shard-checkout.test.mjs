import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readJobSteps, readWorkflow, stepCondition } from './lib/workflow.mjs';

const step = (job, name) => readJobSteps(job).find(s => s.name === name);
const pack = step('build', 'Pack Git objects for unit shards');
const save = step('build', 'Save Git objects for unit shards');
const restore = step('test', 'Restore Git objects for this attempt');
const prime = step('test', 'Prime the shallow Git repository');
const checkout = step('test', 'Checkout repo');
const cleanup = step('cleanup', 'Delete Git objects for this attempt');

function execute(step, cwd, env) {
    const script = step.body.slice(step.body.indexOf('        run: |') + 1)
        .filter(line => line.startsWith('          ')).map(line => line.slice(10)).join('\n');
    return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], { cwd, env, encoding: 'utf8' });
}

describe('unit shard checkout', () => {
    it('restricts the handoff to the same PR attempt and always runs checkout', () => {
        const key = 'unit-head-v1-${{ github.run_id }}-${{ github.run_attempt }}';
        for (const step of [pack, restore, cleanup]) {
            expect(stepCondition(step)).toContain("github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository");
        }
        for (const step of [pack, save, restore, prime, cleanup]) expect(step.body).toContain('        continue-on-error: true');
        for (const step of [save, restore, cleanup]) expect(step.body.join('\n')).toContain(key);
        expect(stepCondition(save)).toBe("steps.pack.outcome == 'success' && steps.plan.outputs.has_tests == 'true' && fromJSON(steps.plan.outputs.shards)[0].total > 1");
        const workflow = readWorkflow();
        expect(workflow).toContain("pack_digest: ${{ steps.save_pack.outcome == 'success' && steps.pack.outputs.digest || '' }}");
        expect(workflow.indexOf(save.name)).toBeGreaterThan(workflow.indexOf('Plan test shards'));
        expect(workflow.indexOf(pack.name)).toBeLessThan(workflow.indexOf('uses: ./.github/actions/mj-setup', workflow.indexOf('  build:\n')));
        for (const step of [restore, cleanup]) expect(stepCondition(step)).toContain("needs.build.outputs.pack_digest != ''");
        expect(restore.body.join('\n')).not.toContain('restore-keys');
        expect(stepCondition(prime)).toBe("steps.objects.outputs.cache-hit == 'true'");
        expect(cleanup.body.join('\n')).toContain('key=$CACHE_KEY&ref=$GITHUB_REF');
        expect(stepCondition(checkout)).toBeUndefined();
        expect(checkout.body).toEqual(expect.arrayContaining([
            '        uses: actions/checkout@v7', '          persist-credentials: false', '          fetch-depth: 1',
            "          clean: ${{ steps.prime.outcome != 'success' }}",
        ]));
    });

    describe('production shell against a local merge commit', () => {
        let root, source, worker, env, file, parent;
        const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
        beforeEach(() => {
            root = mkdtempSync(join(tmpdir(), 'unit-objects-'));
            source = join(root, 'source');
            worker = join(root, 'worker');
            file = join(root, 'unit-head.pack');
            mkdirSync(source);
            mkdirSync(worker);
            env = {
                PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1',
                GITHUB_OUTPUT: join(root, 'out'), RUNNER_TEMP: root,
                GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'example/project', GITHUB_REF: 'refs/pull/42/merge',
            };
            git(source, 'init', '-q', '--template=');
            git(source, 'config', 'user.name', 'Fixture');
            git(source, 'config', 'user.email', 'fixture@example.org');
            writeFileSync(join(source, 'source.txt'), 'tested merge\n');
            git(source, 'add', 'source.txt');
            const tree = git(source, 'write-tree');
            parent = git(source, 'commit-tree', tree, '-m', 'base');
            const head = git(source, 'commit-tree', tree, '-m', 'head');
            env.GITHUB_SHA = git(source, 'commit-tree', tree, '-p', parent, '-p', head, '-m', 'merge');
            git(source, 'update-ref', 'HEAD', env.GITHUB_SHA);
            git(source, 'update-ref', env.GITHUB_REF, env.GITHUB_SHA);
            const result = execute(pack, source, env);
            expect(result.status, result.stderr).toBe(0);
            env.PACK_DIGEST = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('=')[1];
            expect(env.PACK_DIGEST).toBe(createHash('sha256').update(readFileSync(file)).digest('hex'));
        });
        afterEach(() => rmSync(root, { recursive: true, force: true }));

        it('prepares only the tip and materializes identical files after a depth-one fetch', () => {
            const result = execute(prime, worker, env);
            expect(result.status, result.stderr).toBe(0);
            expect(readdirSync(worker)).toEqual(['.git']);
            expect(git(worker, 'remote', 'get-url', 'origin')).toBe('https://github.com/example/project');
            expect(git(worker, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
            expect(git(worker, 'rev-parse', '--is-shallow-repository')).toBe('true');
            expect(git(worker, 'rev-list', 'HEAD')).toBe(env.GITHUB_SHA);
            expect(spawnSync('git', ['cat-file', '-e', parent], { cwd: worker, env }).status).not.toBe(0);
            const ref = 'refs/remotes/pull/42/merge';
            git(worker, 'remote', 'set-url', 'origin', pathToFileURL(source).href);
            env.GIT_TRACE_PACKET = join(root, 'negotiation');
            git(worker, '-c', 'protocol.version=2', 'fetch', '-q', '--no-tags', '--prune', '--no-recurse-submodules',
                '--depth=1', 'origin', '+' + env.GITHUB_SHA + ':' + ref);
            expect(readFileSync(env.GIT_TRACE_PACKET, 'utf8')).toContain('fetch> have ' + env.GITHUB_SHA);
            git(worker, 'checkout', '-q', '--force', ref);
            expect(git(worker, 'rev-parse', 'HEAD')).toBe(env.GITHUB_SHA);
            expect(readFileSync(join(worker, 'source.txt'), 'utf8')).toBe('tested merge\n');
            expect(git(worker, 'status', '--porcelain')).toBe('');
        });

        it.each(['checksum', 'invalid pack', 'wrong commit', 'occupied'])('leaves the workspace untouched on %s', cause => {
            if (cause === 'checksum') env.PACK_DIGEST = '0'.repeat(64);
            if (cause === 'invalid pack') {
                writeFileSync(file, 'truncated');
                env.PACK_DIGEST = createHash('sha256').update('truncated').digest('hex');
            }
            if (cause === 'wrong commit') env.GITHUB_SHA = parent;
            if (cause === 'occupied') writeFileSync(join(worker, '.existing'), 'preserve');
            expect(execute(prime, worker, env).status).not.toBe(0);
            expect(readdirSync(worker)).toEqual(cause === 'occupied' ? ['.existing'] : []);
        });
    });
});
