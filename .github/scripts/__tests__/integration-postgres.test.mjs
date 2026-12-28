// Run the workflow's shard and comparison steps with a fake MJ CLI and the real ratchet.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const workflow = readFileSync(join(repo, '.github/workflows/integration.yml'), 'utf8');
function jobBody(name) {
    return workflow.split(`\n  ${name}:\n`)[1].split(/^  [A-Za-z0-9_-]+:/m, 1)[0];
}
const job = jobBody('integration-postgres');

function script(name) {
    const step = job.split(`      - name: ${name}\n`)[1].split('\n      - ')[0];
    const lines = step.split('        run: |\n')[1].split('\n');
    return lines.filter(line => line.startsWith('          ')).map(line => line.slice(10)).join('\n');
}
const runShards = script('Run integration tier (mj test)');
const ratchet = script('Compare with the known PostgreSQL failures');

function run(mutation, scenario) {
    const dir = mkdtempSync(join(tmpdir(), 'pg-shards-'));
    const env = {
        ...process.env, RUN_MUTATION_TESTS: mutation, SCENARIO: scenario, PARITY_GAP: String(scenario === 'gap'),
        GITHUB_OUTPUT: join(dir, 'outputs'), GITHUB_STEP_SUMMARY: join(dir, 'step summary'),
    };
    const bash = input => spawnSync('bash', ['-e'], {
        cwd: repo, env, input: input.replaceAll('/tmp/', dir + '/'), encoding: 'utf8',
    });
    const stub = `
        psql() { echo 0; }
        node() {
            [[ "$MJ_INTEGRATION_TEST" == 1 && "$RUN_MUTATION_TESTS" == "${mutation}" ]] || return 2
            [[ "$2 $3 $4" == "test suite Integration Tests — Deterministic" ]] || return 2
            local format='' output='' transport=''
            while (( $# )); do
                case "$1" in
                    --format|--output|--transport) printf -v "\${1#--}" '%s' "$2"; shift ;;
                    --format=*) format="\${1#*=}" ;;
                    --output=*) output="\${1#*=}" ;;
                    --transport=*) transport="\${1#*=}" ;;
                esac
                shift
            done
            [[ "$format" == json && -n "$output" && -n "$transport" ]] || return 2
            local oracle='{"oracleType":"example","passed":true}'
            if [[ "$transport" == client ]]; then
                case "$SCENARIO" in
                    empty) echo '{"testResults":[]}' > "$output"; return 0 ;;
                    skip) oracle='{"oracleType":"gate","passed":true,"details":{"Skipped":true,"SkipGate":"mutation"}}' ;;
                    gap) oracle='{"oracleType":"example","passed":false,"message":"Entity MJ: Missing not found in metadata"}' ;;
                esac
            fi
            printf '{"testResults":[{"testName":"%s","status":"Passed","oracleResults":[%s]}]}' "$(basename "$output")" "$oracle" > "$output"
        }
    `;
    try {
        writeFileSync(join(dir, 'pg-parity-gap.txt'), scenario === 'gap' ? 'entity\tMJ: Missing\n' : '');
        const shards = bash(stub + runShards);
        expect(shards.status, shards.stderr).toBe(0);
        const result = bash(ratchet);
        return {
            ...result,
            summary: readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
            output: existsSync(env.GITHUB_OUTPUT) ? readFileSync(env.GITHUB_OUTPUT, 'utf8') : '',
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('integration.yml — PostgreSQL deterministic tier', () => {
    it('arms both databases on the nightly cron and explicit manual opt-in only', () => {
        expect(workflow).toContain("cron: '0 6 * * *'");
        expect(job).toContain("github.event_name != 'schedule' || github.event.schedule == '0 6 * * *'");
        expect(workflow).toMatch(/workflow_dispatch:\s+inputs:\s+run_mutation_tests:\s+description: [^\n]+\s+type: boolean\s+default: false/);
        const mode = "(github.event_name == 'schedule' || inputs.run_mutation_tests)";
        const setting = `RUN_MUTATION_TESTS: \${{ ${mode} && '1' || '' }}`;
        expect(job.split('    steps:')[0]).toContain(setting);
        expect(job.split('    steps:')[0]).toContain(`timeout-minutes: \${{ ${mode} && 90 || 60 }}`);
        expect(jobBody('integration-sqlserver')).toContain(setting);
        expect(jobBody('backstop-alarm')).toContain('integration-postgres');
    });

    it('keeps PG 16 migration, parity handling, both pushes and all five shards', () => {
        expect(job).toContain('image: postgres:16');
        expect(job).toContain('node packages/MJCLI/bin/run.js migrate');
        expect(job).toContain('PARITY_MODE: ${{ needs.changes.outputs.pg }}');
        expect(job).toContain('prune-pg-parity-gap.mjs --mode="$PARITY_MODE"');
        expect(job).toContain('sync push --dir=metadata --ci');
        expect(job).toContain('sync push --dir=metadata-optional/integration-test --ci');
        expect(job).toContain('Boot MJAPI');
        for (const i of [1, 2, 3]) {
            expect(runShards).toContain(`run_shard server-${i} test_s${i} --transport=server --shard=${i}/3 --exclude-test="\${IT128_NAME}"`);
        }
        expect(runShards).toContain('run_shard client test --transport=client');
        expect(runShards).toContain('run_shard perf test_s1 --transport=server --test="${IT128_NAME}"');
        expect(ratchet).toContain('--summary="$GITHUB_STEP_SUMMARY"');
        expect(job).toContain('PARITY_GAP: ${{ steps.parity.outputs.gap }}');
        expect(ratchet).not.toContain('${{');
        expect(ratchet).toContain('--title="PostgreSQL deterministic integration results"');
        expect(ratchet).toContain('--require-mutation-active');
        expect(ratchet).toContain('.github/integration-known-failures/postgresql.json');
        for (const input of [runShards, ratchet]) {
            const syntax = spawnSync('bash', ['-n'], { input, encoding: 'utf8' });
            expect(syntax.status, syntax.stderr).toBe(0);
        }
    });

    it('fails on a gated client oracle when armed, publishes counts and withholds the pass record', () => {
        const result = run('1', 'skip');
        expect(result.status, result.stderr).toBe(1);
        expect(result.summary).toContain('**Ratchet failed**');
        expect(result.summary).toContain('| **All shards** | 5 | 4 | 0 | 1 | 0 | 0 |');
        expect(result.summary).toContain('pg-shard-client.json#gate');
        expect(result.output).toBe('');
    });

    it.each([['', 'skip'], ['1', 'pass']])('allows a clean run (RUN_MUTATION_TESTS=%s, %s)', (mutation, scenario) => {
        const result = run(mutation, scenario);
        expect(result.status, result.stderr).toBe(0);
        expect(result.summary).toContain('**Ratchet passed**');
        expect(result.output).toContain('complete=true');
    });

    it('reports a parity gap without failing nightly or recording a full pass', () => {
        const result = run('1', 'gap');
        expect(result.status, result.stderr).toBe(0);
        expect(result.summary).toContain('Parity gap failures');
        expect(result.output).toBe('');
    });

    it('withholds the pass record when one of the five shards reports no tests', () => {
        const result = run('1', 'empty');
        expect(result.status, result.stderr).toBe(1);
        expect(result.summary).toContain('pg-shard-client.json is empty');
        expect(result.output).toBe('');
    });
});
