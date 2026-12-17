import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
