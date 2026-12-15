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
        expect(workflow).toContain("grep -Fxq '.github/scripts/integration-build.mjs'");
        expect(workflow).toContain("steps.tier.outputs.integration == 'true' && (steps.filter.outputs.exercise_shared == 'true' || steps.plan.outputs.share == 'true')");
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
