import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { shouldShare, stage } from '../integration-build.mjs';

const tasks = Array.from('01234567', digit => ({ hash: digit.repeat(16) }));
const seed = 'turbo-v1-Linux-abc';
const index = 'turbo-index-v1-Linux-abc';
const archives = tasks.map(t => t.hash + '.tar.zst');
const workflow = readFileSync(new URL('../../workflows/integration.yml', import.meta.url), 'utf8');

describe('integration build sharing', () => {
    it('exercises the handoff on producer changes while respecting the integration gate', () => {
        for (const path of [
            '.github/scripts/integration-build.mjs',
            '.github/scripts/pr-build-cache.mjs',
            '.github/actions/restore-pr-build-cache/action.yml',
        ]) {
            expect(workflow).toContain(`- '${path}'`);
            expect(workflow).toContain(`-e '${path}'`);
        }
        expect(workflow).toContain("steps.tier.outputs.integration == 'true' && (steps.filter.outputs.exercise_shared == 'true' || steps.plan.outputs.share == 'true')");
    });

    it('only augments the shared build and world harness for same-repo PRs, after restoring the base seed', () => {
        const action = '- uses: ./.github/actions/restore-pr-build-cache';
        const producer = workflow.split('\n  integration-build:\n')[1].split('\n  integration-sqlserver:\n')[0];
        const sqlJob = workflow.split('\n  integration-sqlserver:\n')[1].split('\n  integration-sqlserver-gate:\n')[0];
        const pgJob = workflow.split('\n  integration-postgres:\n')[1].split('\n  record-integration-pass:\n')[0];
        expect(sqlJob).not.toContain(action);
        expect(pgJob).not.toContain(action);
        const [before, after] = producer.split(action);
        expect(before).toContain('Restore the turbo build seed from next');
        expect(after.trimStart()).toMatch(/^if: github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository\n +continue-on-error: true/);
        expect(after).toContain('npx turbo build "${FILTERS[@]}" --summarize');
    });

    it('keeps warm and small rebuilds parallel, sharing substantial and fully cold builds', () => {
        expect(shouldShare(tasks, seed, index, archives.join('\n'))).toBe(false);
        expect(shouldShare(tasks, seed, index, archives.slice(1).join('\n'))).toBe(false);
        expect(shouldShare(tasks, seed, index, archives.slice(2).join('\n'))).toBe(true);
        expect(shouldShare(tasks, '', '', '')).toBe(true);
    });

    it('ignores stale, missing or invalid indexes and malformed graphs', () => {
        expect(shouldShare(tasks, seed, index + '1', archives[0])).toBe(false);
        expect(shouldShare(tasks, seed, '', '')).toBe(false);
        expect(shouldShare(tasks, seed, index, 'bad')).toBe(false);
        expect(shouldShare([{}], '', '', '')).toBe(false);
    });

    it('copies only current task entries and rejects incomplete caches', () => {
        const dir = mkdtempSync(join(tmpdir(), 'integration-stage-'));
        try {
            const pair = [archives[0], tasks[0].hash + '-meta.json'];
            for (const file of [...pair, archives[1]]) writeFileSync(join(dir, file), file);
            stage([tasks[0]], dir, join(dir, 'artifact'));
            expect(readdirSync(join(dir, 'artifact')).sort()).toEqual(pair.sort());
            expect(() => stage([tasks[1]], dir, join(dir, 'partial'))).toThrow();
        } finally {
            rmSync(dir, { recursive: true });
        }
    });

    it('scopes artifacts to the PR attempt and retains a local build after a failed transfer', () => {
        const name = 'name: integration-build-${{ github.run_id }}-${{ github.run_attempt }}';
        expect(workflow.split(name)).toHaveLength(4);
        for (const job of ['integration-sqlserver', 'integration-postgres']) {
            const body = workflow.split('\n  ' + job + ':\n')[1].split(/^  [\w-]+:$/m)[0];
            expect(body).toContain("github.event_name == 'pull_request' && needs.integration-build.result == 'success'");
            expect(body).toMatch(/continue-on-error: true\n +uses: actions\/download-artifact/);
            expect(body).toContain("steps.install-graph.outcome != 'success'");
            expect(body).toMatch(/- name: Build integration graph \+ CLI \+ MJAPI\n(?: +#.*\n)* +run: \|[\s\S]*?npx turbo build/);
        }
    });
});

describe('bounded SQL image pulls', () => {
    it.each(['retry', 'fail', 'local'])('handles %s without a Docker daemon', mode => {
        const dir = mkdtempSync(join(tmpdir(), 'integration-pull-'));
        const script = fileURLToPath(new URL('../integration-sql-images.sh', import.meta.url));
        const env = { ...process.env, PATH: dir + ':' + process.env.PATH, RUNNER_TEMP: dir, MODE: mode };
        try {
            mkdirSync(join(dir, 'integration-images'));
            writeFileSync(join(dir, 'integration-images', 'log'), '');
            const stub = (name, body) => writeFileSync(join(dir, name), '#!/bin/bash\n' + body, { mode: 0o755 });
            stub('timeout', '[[ "$*" == "-k 10s 180s docker pull"* ]] || exit 2; shift 3; exec "$@"');
            stub('sleep', 'exit 0');
            stub('docker', `
                if [[ "$1" == image ]]; then [[ "$MODE" == local ]]; exit $?; fi
                if [[ "$3" == *tools ]]; then exit 0; fi
                echo pull >> "$RUNNER_TEMP/pulls"
                [[ "$MODE" != fail && $(wc -l < "$RUNNER_TEMP/pulls") -ge 2 ]]
            `);
            const run = phase => spawnSync('bash', [script, phase], { env, timeout: 3000 }).status;
            expect(run('pull')).toBe(mode === 'fail' ? 1 : 0);
            expect(run('wait')).toBe(mode === 'fail' ? 1 : 0);
            if (mode === 'local') expect(readdirSync(dir)).not.toContain('pulls');
            else expect(readFileSync(join(dir, 'pulls'), 'utf8').trim().split('\n')).toHaveLength(mode === 'fail' ? 3 : 2);
        } finally {
            rmSync(dir, { recursive: true });
        }
    });
});

describe('SQL Server startup during setup', () => {
    it('requires readiness before provisioning on every deterministic worker', () => {
        const sql = workflow.split('\n  integration-sqlserver:\n')[1].split('\n  integration-sqlserver-gate:\n')[0];
        expect(sql).toMatch(/integration-sql-images\.sh start --boot[\s\S]*?mj-setup[\s\S]*?npx turbo build[\s\S]*?integration-sql-images\.sh wait[\s\S]*?CREATE DATABASE/);
    });

    it.each([
        ['retry', 0, 2, 2],
        ['startup-failure', 1, 3, 0],
        ['never-ready', 1, 1, 30],
    ])('joins the background process and propagates %s', (mode, expected, starts, probes) => {
        const dir = mkdtempSync(join(tmpdir(), 'integration-boot-'));
        const script = fileURLToPath(new URL('../integration-sql-images.sh', import.meta.url));
        const env = { ...process.env, PATH: dir + ':' + process.env.PATH, RUNNER_TEMP: dir, MODE: mode };
        try {
            const stub = (name, body) => writeFileSync(join(dir, name), '#!/bin/bash\n' + body, { mode: 0o755 });
            stub('sleep', 'exec /bin/sleep 0.01');
            stub('docker', `
                if [[ "$1" == image || "$1" == rm ]]; then exit 0; fi
                if [[ "$*" == *"--name sql"* ]]; then
                    echo start >> "$RUNNER_TEMP/events"
                    [[ "$MODE" != startup-failure && ( "$MODE" != retry || $(grep -c start "$RUNNER_TEMP/events") -gt 1 ) ]]
                elif [[ "$*" == *"SELECT 1"* ]]; then
                    echo probe >> "$RUNNER_TEMP/events"
                    [[ "$MODE" == retry && $(grep -c probe "$RUNNER_TEMP/events") -gt 1 ]]
                else
                    exit 2
                fi
            `);
            const run = (...args) => spawnSync('bash', [script, ...args], { env, timeout: 5000 }).status;
            expect(run('start', '--boot')).toBe(0);
            expect(run('wait')).toBe(expected);
            expect(readFileSync(join(dir, 'events'), 'utf8')).toBe('start\n'.repeat(starts) + 'probe\n'.repeat(probes));
        } finally {
            rmSync(dir, { recursive: true });
        }
    });
});
