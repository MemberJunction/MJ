// Run the actual workflow shell with a fake CLI and a ready scheduler. No database or build needed.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(new URL('../../workflows/integration.yml', import.meta.url), 'utf8');
const job = workflow.split('\n  integration-sqlserver:\n')[1].split('\n  integration-sqlserver-gate:\n')[0];
const workers = job.match(/worker: \[(.+)\]/)[1].split(', ');
const perf = 'IT128 - Performance and Agent Overhead Benchmark';

function step(name) {
    return job.split(`      - name: ${name}\n`)[1].split('\n      - ')[0];
}

function script(name, dir) {
    const lines = step(name).split('        run: |\n')[1].split('\n');
    const end = lines.findIndex(line => line.trim() && !line.startsWith('          '));
    return lines.slice(0, end < 0 ? lines.length : end).map(line => line.slice(10)).join('\n')
        .replaceAll('/tmp/', dir + '/');
}

function run(worker, fault = '') {
    const dir = mkdtempSync(join(tmpdir(), 'sql-workers-'));
    const env = {
        ...process.env, SQL_WORKER: worker, SQL_WORKERS: String(workers.length), FAULT: fault,
        GITHUB_ENV: join(dir, 'env'), GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    };
    const stub = `
        docker() { echo 0; }
        node() {
            [[ "$MJ_INTEGRATION_TEST" == 1 && "$5" == --format=json && "$6" == --output ]] || return 2
            if [[ "$FAULT" != missing ]]; then
                echo '{"totalTests":1,"failedTests":0,"passedTests":1,"testResults":[{"status":"Passed"}]}' > "$7"
            fi
            if [[ "$FAULT" == failed && "$9" == --shard=2/9 ]]; then return 1; fi
        }
    `;
    try {
        const result = spawnSync('bash', ['-c', stub + script('Run integration tier (mj test)', dir)], { env, encoding: 'utf8' });
        env.SQL_SHARDS = readFileSync(env.GITHUB_ENV, 'utf8').trim().split('=')[1];
        const summary = spawnSync('bash', ['-c', script('Publish suite summary', dir)], { env, encoding: 'utf8' });
        return {
            result, summary,
            statuses: env.SQL_SHARDS.split(' ').map(name =>
                readFileSync(join(dir, `integration-shard-${name}.status`), 'utf8').split('\t').slice(0, 3)),
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('SQL Server integration fan-out', () => {
    it('covers all nine server shards once, one ordered client group, and one quiet perf run', () => {
        expect(workers).toEqual(['1', '2', '3', 'client']);
        const statuses = workers.flatMap(worker => {
            const { result, summary, statuses } = run(worker);
            expect(result.status, result.stderr).toBe(0);
            expect(summary.status, summary.stderr).toBe(0);
            if (worker === '1') {
                for (const n of [1, 2, 3]) {
                    expect(result.stdout).toMatch(new RegExp('server-' + n + '\\] Finished.*perf\\] Starting', 's'));
                }
            }
            return statuses;
        });
        expect(statuses).toHaveLength(11);
        for (let i = 0; i < 9; i++) {
            expect(statuses).toContainEqual([`server-${i + 1}`, `test_s${i % 3 + 1}`,
                `--transport=server --shard=${i + 1}/9 --exclude-test=${perf}`]);
        }
        expect(statuses).toContainEqual(['client', 'test', '--transport=client']);
        expect(statuses).toContainEqual(['perf', 'test_s1', `--transport=server --test=${perf}`]);
    });

    it('fails a worker on one failed CLI or a missing result even if the CLI exited zero', () => {
        expect(run('1', 'failed').result.status).toBe(1);
        expect(run('client', 'missing').summary.status).toBe(1);
    });

    it('preserves the aggregate verdict, unique artifact names and the client-only wire check', () => {
        expect(job).toContain('fail-fast: false');
        expect(job).toContain('SQL_WORKERS: ${{ strategy.job-total }}');
        expect(step('Verify the over-the-wire FLS bundles ran (IT92, IT134)')).toContain("if: matrix.worker == 'client'");
        expect(step('Clone isolated worker databases for parallel server shards')).toContain("if: matrix.worker != 'client'");
        expect(step('Upload IT128 performance benchmark report')).toContain('if: always() && matrix.worker == 1');
        expect(step('Upload MJAPI log on failure')).toContain('${{ matrix.worker }}');
        const gate = workflow.split('\n  integration-sqlserver-gate:\n')[1].split('\n  integration-postgres:')[0];
        expect(gate).toContain('name: Integration (SQL Server, deterministic)');
        expect(gate).toContain('run: test "${{ needs.integration-sqlserver.result }}" = success');
        expect(gate).toContain(job.split('    if: |')[1].split('    timeout-minutes:')[0]);
        expect(workflow).toContain("needs.integration-sqlserver-gate.result == 'success'");
    });
});
