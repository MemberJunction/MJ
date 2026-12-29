import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alarmFor } from '../backstop-alarm.mjs';

const WORKFLOW_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'workflows', 'pg-migrations.yml');

/** Extract `{ stepLines, runScript, codeOnly }` for a named step in pg-migrations.yml's pg-parity job. */
function readPgParityStep(stepName) {
    const text = readFileSync(WORKFLOW_PATH, 'utf8');
    const lines = text.split('\n');
    let inParity = false;
    let inStep = false;
    const stepLines = [];

    for (const line of lines) {
        const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
        if (jobMatch) {
            if (inParity && inStep) break;
            inParity = jobMatch[1] === 'pg-parity';
            continue;
        }
        if (!inParity) continue;

        // Match any step boundary (including unnamed `- uses:` steps) so subsequent steps never bleed in.
        const stepMatch = /^ {6}- /.exec(line);
        if (stepMatch) {
            if (inStep) break;
            const nameMatch = /^ {6}- name:\s*(.+?)\s*(?:#.*)?$/.exec(line);
            inStep = nameMatch !== null && nameMatch[1] === stepName;
            continue;
        }
        if (inStep) stepLines.push(line);
    }

    const runIdx = stepLines.findIndex((line) => /^ {8}run:\s*\|/.test(line));
    const runLines = [];
    if (runIdx >= 0) {
        for (let i = runIdx + 1; i < stepLines.length; i++) {
            const line = stepLines[i];
            if (line === '' || /^ {10}/.test(line)) {
                runLines.push(line.slice(10));
            } else if (!/^\s*(?:#.*)?$/.test(line)) {
                break;
            }
        }
    }

    const runScript = runLines.join('\n');
    const codeOnly = runLines
        .filter((line) => !line.trimStart().startsWith('#'))
        .join('\n');

    return { body: stepLines.join('\n'), runScript, codeOnly };
}

describe('pg-migrations.yml — idempotency isolation & virtual-field parity', () => {
    it('runs the idempotency check on a TEMPLATE clone rather than mutating mj_pg_ci', () => {
        const { runScript, codeOnly } = readPgParityStep('Verify migration idempotency (second-pass apply)');
        expect(codeOnly).toBeTruthy();

        expect(codeOnly).toContain('PGDATABASE=postgres psql -v ON_ERROR_STOP=1');
        expect(codeOnly).toContain('pg_terminate_backend(pid, 5000)');
        expect(codeOnly).toMatch(/CREATE DATABASE\b.*TEMPLATE\s+mj_pg_ci/i);
        expect(codeOnly).toMatch(/export\s+PGDATABASE=["']?\$IDEMPOTENCY_DB["']?/);
        expect(codeOnly).toMatch(/DROP DATABASE IF EXISTS\b.*\$IDEMPOTENCY_DB/i);
        expect(codeOnly).toContain('trap cleanup EXIT');
        expect(codeOnly).not.toMatch(/\bTMPDIR=/);
        expect(codeOnly).toContain('IDEMPOTENCY_TMPDIR=');

        // Ensure pg_terminate_backend, DROP DATABASE, and CREATE DATABASE are never bundled
        // inside a single `-c "..."` implicit transaction block.
        const cArgs = [...codeOnly.matchAll(/-c\s+"([^"]+)"/g)].map((m) => m[1]);
        expect(cArgs.length).toBeGreaterThanOrEqual(4);
        for (const arg of cArgs) {
            const hasDbDdl = /\b(?:DROP|CREATE)\s+DATABASE\b/i.test(arg);
            if (hasDbDdl) {
                expect(arg).not.toMatch(/;\s*\S/);
                expect(arg).not.toContain('pg_terminate_backend');
            }
        }

        // Ensure nothing later in Step 5b switches back to the main mj_pg_ci database
        // (exact token check so mj_pg_ci_idempotency or $IDEMPOTENCY_DB remain distinct).
        const exportMatch = /export\s+PGDATABASE=["']?\$IDEMPOTENCY_DB["']?/.exec(codeOnly);
        expect(exportMatch).not.toBeNull();
        const afterExport = codeOnly.slice(exportMatch.index + exportMatch[0].length);
        expect(afterExport).not.toMatch(/(?<![A-Za-z0-9_])mj_pg_ci(?![A-Za-z0-9_])/);

        // Ensure Step 5b reports template copy failures explicitly and never ignores psql errors in mapfile.
        expect(codeOnly).toContain('GITHUB_STEP_SUMMARY');
        expect(codeOnly).toContain('copy_failed=true');
        expect(codeOnly).toContain('APPLIED_VERSIONS_RAW=$(psql -v ON_ERROR_STOP=1');
        expect(codeOnly).not.toMatch(/mapfile\s+-t\s+APPLIED_VERSIONS\s+<\s*<\(/);
        expect(codeOnly).toContain('${#APPLIED_VERSIONS[@]}');

        const syntax = spawnSync('bash', ['-n'], { input: runScript, encoding: 'utf8' });
        expect(syntax.status, syntax.stderr).toBe(0);
    });

    it('checks virtual/EntityField columns, base-table columns, missing views, and alternate views in Step 6b', () => {
        const { runScript, codeOnly } = readPgParityStep('Verify PG base-view column parity');
        expect(codeOnly).toBeTruthy();

        expect(codeOnly).toContain('ON_ERROR_STOP=1');
        expect(codeOnly).toContain("<<'SQL'");
        expect(codeOnly).toContain('ENTITIES_COUNT');
        expect(codeOnly).toContain('FIELDS_COUNT');
        expect(codeOnly).toContain('VIRTUAL_FIELDS_COUNT');
        expect(codeOnly).toContain('__mj."EntityField"');
        expect(codeOnly).toContain('ef."IsVirtual"');
        expect(codeOnly).toContain('ef."Status" <> \'Disabled\'');
        expect(codeOnly).toContain('e."BaseTable"');
        expect(codeOnly).toContain('e."Status" <> \'Disabled\'');
        expect(codeOnly).toContain('__mj."EntityAlternateBaseView"');
        expect(codeOnly).toContain('COALESCE(NULLIF(TRIM(abv."SchemaName"), \'\'), e."SchemaName")');
        expect(codeOnly).not.toContain('\\"Entity\\"');

        const syntax = spawnSync('bash', ['-n'], { input: runScript, encoding: 'utf8' });
        expect(syntax.status, syntax.stderr).toBe(0);
    });

    it('checks Step 5b outcome in the Step 7 parity report so failed copies cannot silently vanish as green', () => {
        const { body, runScript, codeOnly } = readPgParityStep('Generate parity report');
        expect(body).toContain('steps.idempotency.outcome');
        expect(body).toContain('steps.idempotency.outputs.copy_failed');
        expect(codeOnly).toContain('IDEMPOTENCY_OUTCOME');
        expect(codeOnly).toContain('IDEMPOTENCY_COPY_FAILED');
        expect(codeOnly).toContain('exit 1');

        const syntax = spawnSync('bash', ['-n'], { input: runScript, encoding: 'utf8' });
        expect(syntax.status, syntax.stderr).toBe(0);
    });

    it('runs Step 6b after Step 5b so any accidental DB corruption would still be caught', () => {
        const text = readFileSync(WORKFLOW_PATH, 'utf8');
        const idempotencyIdx = text.indexOf('- name: Verify migration idempotency (second-pass apply)');
        const parityIdx = text.indexOf('- name: Verify PG base-view column parity');
        expect(idempotencyIdx).toBeGreaterThan(-1);
        expect(parityIdx).toBeGreaterThan(idempotencyIdx);
    });

    it('runs pure static PG migration file and content checks before mj-setup and Build MJ CLI + SQLConverter', () => {
        const text = readFileSync(WORKFLOW_PATH, 'utf8');
        const committedIdx = text.indexOf('- name: Verify committed PG migration files');
        const contentIdx = text.indexOf('- name: Verify PG migration content');
        const setupIdx = text.indexOf('uses: ./.github/actions/mj-setup');
        const buildIdx = text.indexOf('- name: Build MJ CLI + SQLConverter');
        expect(committedIdx).toBeGreaterThan(-1);
        expect(contentIdx).toBeGreaterThan(committedIdx);
        expect(setupIdx).toBeGreaterThan(contentIdx);
        expect(buildIdx).toBeGreaterThan(setupIdx);
    });
});

describe('pg-migrations.yml — PG 17 nightly smoke gate', () => {
    const repo = resolve(dirname(WORKFLOW_PATH), '../..');
    const workflow = readFileSync(WORKFLOW_PATH, 'utf8');
    const parity = readPgParityStep('(Nightly) Find a parity gap and prune metadata if needed');
    const sync = readPgParityStep('(Nightly) Sync push metadata to PG');
    const subset = readPgParityStep('(Nightly) Run integration subset against PostgreSQL');
    const verdict = readPgParityStep('(Nightly) PostgreSQL 17 smoke verdict');
    const events = "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'";

    it('probes the migrated database before either push and runs the shared checker after the subset', () => {
        expect(workflow).toContain("cron: '15 6 * * *'");
        expect(workflow).toContain('image: postgres:17');
        for (const step of [parity, sync, subset, verdict]) {
            expect(step.body).toContain(events);
            expect(step.body).not.toContain('continue-on-error: true');
            expect(step.codeOnly).not.toContain('${{');
            const syntax = spawnSync('bash', ['-n'], { input: step.runScript, encoding: 'utf8' });
            expect(syntax.status, syntax.stderr).toBe(0);
        }
        expect(parity.body).toContain('id: pg_parity_gap');
        expect(parity.body).toContain('PGDATABASE: mj_pg_ci');
        expect(parity.body).toContain("PARITY_MODE: ${{ github.event_name == 'schedule' && 'regressions' || 'gate' }}");
        expect(parity.codeOnly.match(/psql -v ON_ERROR_STOP=1/g)).toHaveLength(2);
        expect(parity.codeOnly).toContain('--gap-out=/tmp/pg17-parity-gap.txt');
        expect(workflow.indexOf('id: pg_parity_gap')).toBeLessThan(workflow.indexOf('id: pg_sync'));
        expect(sync.body).toContain("steps.pg_parity_gap.outcome == 'success'");
        expect(sync.codeOnly).toContain('sync push --dir=metadata --ci');
        expect(sync.codeOnly).toContain('sync push --dir=metadata-optional/integration-test --ci');
        expect(subset.body).toContain("steps.pg_sync.outcome == 'success'");
        expect(subset.body).toContain("MJ_INTEGRATION_TEST: '1'");
        expect(subset.codeOnly).not.toMatch(/test suite|\bjq\b/);
        expect(subset.codeOnly).toContain('node .github/scripts/check-integration-known-failures.mjs');
        expect(subset.codeOnly).toContain('.github/integration-known-failures/postgresql.json');
        expect(verdict.body).toContain(`!cancelled() && (${events})`);
        expect(verdict.body).toContain('steps.pg_parity_gap.outputs.gap');
        for (const id of ['pg_parity_gap', 'pg_sync', 'pg_subset']) {
            expect(verdict.body).toContain(`steps.${id}.outcome`);
        }
    });

    // Give the real pruner one missing entity in metadata and one missing field in the optional tree.
    function seedMetadata(dir) {
        const entityDir = join(dir, 'metadata/new-entity');
        const fieldsDir = join(dir, 'metadata-optional/integration-test/fields');
        mkdirSync(entityDir, { recursive: true });
        mkdirSync(fieldsDir, { recursive: true });
        writeFileSync(join(entityDir, '.mj-sync.json'), JSON.stringify({ entity: 'MJ: New Entity' }));
        writeFileSync(join(fieldsDir, '.mj-sync.json'), JSON.stringify({ entity: 'MJ: Entity Fields' }));
        writeFileSync(join(fieldsDir, 'settings.json'), JSON.stringify([
            { fields: { ID: '@lookup:MJ: Entity Fields.Name=NewField&Entity=MJ: Actions' } },
            { fields: { ID: '@lookup:MJ: Entity Fields.Name=Name&Entity=MJ: Actions' } },
        ]));
    }

    const probes = `
        psql() {
            case "$*" in
                *EntityField*)
                    printf 'MJ: Actions\\tName\\n'
                    if [[ "$GAP" == false ]]; then printf 'MJ: Actions\\tNewField\\n'; fi ;;
                *Entity*)
                    printf 'MJ: Entity Fields\\nMJ: Actions\\n'
                    if [[ "$GAP" == false ]]; then echo 'MJ: New Entity'; fi ;;
                *) return 1 ;;
            esac
        }
    `;

    // Mirror RunCommand.Execute: write one result or a RepeatCount array before the skip gate exits.
    const fakeCLI = `
        const { values, positionals } = require('node:util').parseArgs({
            allowPositionals: true,
            options: { name: { type: 'string' }, format: { type: 'string' }, output: { type: 'string' } },
        });
        const { appendFileSync, writeFileSync } = require('node:fs');
        const { name, format, output } = values;
        if (positionals.join(' ') !== 'test run' || !name || format !== 'json' || !output) process.exit(2);
        appendFileSync('calls', name + '\\n');
        const result = (status, oracle) => ({ testName: name, status, oracleResults: [oracle] });
        const check = { oracleType: name.split(' ')[0].toLowerCase() + '.A', passed: true };
        const pass = result('Passed', check);
        let data = pass;
        if (name.startsWith('IT38 ')) {
            const fault = process.env.FAULT;
            if (fault === 'missing') process.exit(0);
            if (fault === 'cli') process.exitCode = 1;
            if (fault === 'gap' || fault === 'regression') {
                const message = fault === 'gap' ? 'column "NewField" does not exist' : 'permission denied on NewField';
                data = [pass, result('Failed', { ...check, passed: false, message }), pass];
                process.exitCode = 1;
            }
        } else if (name.startsWith('IT39 ')) {
            data = result('Skipped', { ...check, details: { Skipped: true, SkipAllowed: true } });
        }
        writeFileSync(output, JSON.stringify(data));
    `;

    function smokeRun(fault, mode = 'regressions') {
        const dir = mkdtempSync(join(tmpdir(), 'pg-smoke-'));
        const gap = fault === 'gap' || fault === 'regression';
        const env = {
            ...process.env, FAULT: fault, GAP: String(gap), PARITY_MODE: mode,
            GITHUB_OUTPUT: join(dir, 'outputs'), GITHUB_STEP_SUMMARY: join(dir, 'step summary'),
            PARITY: 'skipped', PARITY_GAP: '', SYNC: 'skipped', SUBSET: 'skipped',
        };
        const bash = input => spawnSync('bash', ['-e'], {
            cwd: dir, env, encoding: 'utf8',
            input: input.replaceAll('/tmp/', dir + '/').replaceAll('.github/', `"${repo}/.github/"`),
        });
        try {
            seedMetadata(dir);
            mkdirSync(join(dir, 'packages/MJCLI/bin'), { recursive: true });
            writeFileSync(join(dir, 'packages/MJCLI/bin/run.js'), fakeCLI);
            if (fault !== 'upstream') {
                const prune = bash(probes + parity.runScript);
                expect(prune.status, prune.stderr).toBe(gap && mode === 'gate' ? 1 : 0);
                env.PARITY = prune.status === 0 ? 'success' : 'failure';
                env.PARITY_GAP = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().replace(/^gap=/, '');
                expect(env.PARITY_GAP).toBe(String(gap));
                const pruned = gap && mode === 'regressions';
                expect(existsSync(join(dir, 'metadata/new-entity'))).toBe(!pruned);
                expect(JSON.parse(readFileSync(join(dir, 'metadata-optional/integration-test/fields/settings.json'), 'utf8')))
                    .toHaveLength(pruned ? 1 : 2);
                if (pruned) expect(prune.stdout).toContain('::warning title=PostgreSQL parity gap');
            }
            if (env.PARITY === 'success') env.SYNC = fault === 'sync' ? 'failure' : 'success';
            if (env.SYNC === 'success') {
                const run = bash(subset.runScript);
                expect(run.status, run.stderr).toBe(['cli', 'missing', 'regression'].includes(fault) ? 1 : 0);
                env.SUBSET = run.status === 0 ? 'success' : 'failure';
                const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
                expect(calls.map(name => name.split(' ')[0])).toEqual(['IT38', 'IT39', 'IT48', 'IT20', 'IT87', 'IT02', 'IT35', 'IT102']);
            }
            const result = bash(verdict.runScript);
            return { ...result, summary: readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') };
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }

    it('reports all eight inputs with real skips separate from passes', () => {
        const result = smokeRun('');
        expect(result.status, result.stderr).toBe(0);
        expect(result.summary).toContain('## PostgreSQL 17 functional smoke subset');
        expect(result.summary).toContain('| Parity gap | false |');
        expect(result.summary).toContain('| **All shards** | 8 | 7 | 0 | 1 | 0 | 0 |');
        expect(result.summary.match(/\| pg17-subset-\d+\.json \|/g)).toHaveLength(8);
    });

    it('prunes both trees on schedule and attributes a failed repeat to the exact gap', () => {
        const result = smokeRun('gap');
        expect(result.status, result.stderr).toBe(0);
        expect(result.summary).toContain('| Parity gap | true |');
        expect(result.summary).toContain('| **All shards** | 8 | 6 | 1 | 1 | 0 | 1 |');
        expect(result.summary).toContain('### Parity gap failures\n\n- it38.A — column "NewField" does not exist');
        expect(result.summary).toContain('| Smoke subset | success |');
    });

    it.each([
        ['regression', 'it38.A — permission denied on NewField'],
        ['cli', 'without a recorded failure'],
        ['missing', 'is missing or unreadable'],
    ])('runs all eight bundles and fails on a %s error', (fault, reason) => {
        const result = smokeRun(fault);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('::error::');
        expect(result.summary).toContain('**Ratchet failed**');
        expect(result.summary).toContain(reason);
        expect(result.summary).toContain('| Smoke subset | failure |');
    });

    it('stops on a dispatch gap and does not blame the skipped sync', () => {
        const result = smokeRun('gap', 'gate');
        expect(result.status).toBe(1);
        expect(result.summary).toContain('| Parity gap | true |');
        expect(result.summary).toContain('| Metadata sync | skipped |');
        expect(result.stdout).toMatch(/::error::.*parity/i);
        expect(result.stdout).not.toMatch(/::error::.*metadata sync/i);
    });

    it('identifies a sync failure without reporting a smoke failure', () => {
        const result = smokeRun('sync');
        expect(result.status).toBe(1);
        expect(result.summary).toContain('| Metadata sync | failure |');
        expect(result.summary).toContain('| Smoke subset | skipped |');
        expect(result.stdout).toMatch(/::error::.*metadata sync/i);
    });

    it('reports skipped steps without another failure after an upstream error', () => {
        const result = smokeRun('upstream');
        expect(result.status).toBe(0);
        expect(result.summary).toContain('| Metadata sync | skipped |');
        expect(result.summary).toContain('| Smoke subset | skipped |');
        expect(result.stdout).not.toContain('::error::');
    });

    it('watches both jobs and keeps separate, untruncated nightly and push labels', () => {
        const alarm = workflow.split('\n  backstop-alarm:\n')[1];
        const push = 'PostgreSQL migration validation';
        const nightly = 'PG Migration Validation (Nightly)';
        expect(alarm).toContain('needs: [pg-parity, managed-host]');
        expect(alarm).toContain("if: always() && (github.event_name == 'push' || github.event_name == 'schedule') && github.ref_name == 'next'");
        expect(alarm).toContain(`ALARM_WORKFLOW: \${{ github.event_name == 'schedule' && '${nightly}' || '${push}' }}`);
        expect(alarm).toContain('red --workflow "$ALARM_WORKFLOW"');
        expect(alarm).toContain('green --workflow "$ALARM_WORKFLOW"');
        expect(alarmFor(nightly).label).toBe('backstop-alarm-pg-migration-validation-nightly');
        expect(alarmFor(nightly).label).not.toBe(alarmFor(push).label);
    });
});
