import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CHANGES_WORKFLOW_PATH = resolve(REPO_ROOT, '.github/workflows/changes.yml');
const AUDIT_WORKFLOW_PATH = resolve(REPO_ROOT, '.github/workflows/migration-gates-audit.yml');
const DEPLOYMENT_DOC_PATH = resolve(REPO_ROOT, 'DEPLOYMENT.md');

/**
 * Extract unique `.github/scripts/(check|validate)-*.{mjs,sh}` paths invoked in a workflow
 * (excluding `--self-test` invocations).
 */
function extractMigrationGateScripts(workflowText) {
    const scripts = new Set();
    for (const line of workflowText.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('#') || trimmed.includes('--self-test')) continue;
        const matches = trimmed.matchAll(/\.github\/scripts\/((?:check|validate)-[A-Za-z0-9._-]+\.(?:mjs|sh))/g);
        for (const m of matches) {
            scripts.add(m[1]);
        }
    }
    return [...scripts].sort();
}

/** Extract all `run: |` shell blocks from a workflow YAML file. */
function extractRunBlocks(workflowText) {
    const lines = workflowText.split('\n');
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
        const runMatch = /^(\s*)run:\s*\|\s*$/.exec(lines[i]);
        if (!runMatch) continue;
        const bodyIndent = runMatch[1].length + 2;
        const bodyLines = [];
        for (let j = i + 1; j < lines.length; j++) {
            const line = lines[j];
            if (line === '') {
                bodyLines.push('');
                continue;
            }
            const leadingSpaces = line.match(/^ */)[0].length;
            if (leadingSpaces >= bodyIndent) {
                bodyLines.push(line.slice(bodyIndent));
            } else {
                break;
            }
        }
        blocks.push(bodyLines.join('\n'));
    }
    return blocks;
}

describe('migration gate forward-only blind spot coverage (#4384)', () => {
    it('keeps changes.yml scoped to the PR base branch without a workflow-level paths filter', () => {
        const changes = readFileSync(CHANGES_WORKFLOW_PATH, 'utf8');
        const triggers = changes.split(/^jobs:$/m)[0];
        expect(triggers).not.toMatch(/^ {4}paths(-ignore)?:/m);
        expect(changes).toContain('origin ${{ github.event.pull_request.base.ref }}');
        expect(changes).toContain('git diff --name-only --no-renames');
    });

    it('ships a dedicated report-only audit workflow covering schedule, manual dispatch, and gate PRs into next', () => {
        expect(existsSync(AUDIT_WORKFLOW_PATH), 'migration-gates-audit.yml must exist').toBe(true);
        const audit = readFileSync(AUDIT_WORKFLOW_PATH, 'utf8');
        const triggers = audit.split(/^jobs:$/m)[0];

        expect(triggers).toMatch(/^ {2}schedule:/m);
        expect(triggers).toMatch(/cron:\s*['"][^'"]+['"]/);
        expect(triggers).toMatch(/^ {2}workflow_dispatch:/m);
        expect(triggers).toMatch(/^ {2}pull_request:/m);
        expect(triggers).toMatch(/branches:\s*\n\s*-\s*next\b/);
        // Must not trigger on PRs into main (changes.yml stays the sole release-PR workflow).
        expect(triggers).not.toMatch(/branches:\s*\n(?:\s*-\s*[^\n]+\n)*\s*-\s*main\b/);

        // Least privilege and no legacy cache: pnpm.
        expect(audit).toMatch(/^permissions:\s*\n\s*contents:\s*read\b/m);
        expect(audit).not.toMatch(/^\s*cache:\s*'?pnpm'?\s*$/m);
    });

    it('audits every migration gate script invoked by changes.yml', () => {
        expect(existsSync(AUDIT_WORKFLOW_PATH), 'migration-gates-audit.yml must exist').toBe(true);
        const changes = readFileSync(CHANGES_WORKFLOW_PATH, 'utf8');
        const audit = readFileSync(AUDIT_WORKFLOW_PATH, 'utf8');

        const changesGates = extractMigrationGateScripts(changes);
        expect(changesGates.length).toBeGreaterThanOrEqual(5);

        const auditGates = new Set(extractMigrationGateScripts(audit));
        const missing = changesGates.filter((script) => !auditGates.has(script));
        expect(missing, `Gate script(s) in changes.yml missing from migration-gates-audit.yml: ${missing.join(', ')}`).toEqual([]);
    });

    it('runs both full-tree and unreleased origin/main..HEAD audits without masking exit codes', () => {
        expect(existsSync(AUDIT_WORKFLOW_PATH), 'migration-gates-audit.yml must exist').toBe(true);
        const audit = readFileSync(AUDIT_WORKFLOW_PATH, 'utf8');

        expect(audit).toContain('check-migration-entityfield-sequence.mjs --all');
        expect(audit).toContain('check-migration-no-prune.mjs --all');
        expect(audit).toContain('check-codegen-tail.mjs');
        expect(audit).toContain('validate-migration-filenames.sh');
        expect(audit).toContain('git fetch --no-tags --depth=1 --filter=blob:none origin main');
        expect(audit).toContain('check-migration-entityfield-sequence.mjs "$BASE" "$HEAD"');
        expect(audit).toContain('check-migration-no-prune.mjs "$BASE" "$HEAD"');
        expect(audit).toContain('check-migration-id-determinism.sh "$BASE" "$HEAD"');

        // Report-only: warnings and step summary, never piping gate commands to tail/head/grep.
        expect(audit).toContain('::warning::');
        expect(audit).toContain('GITHUB_STEP_SUMMARY');
        expect(audit).not.toMatch(/check-(?:migration|codegen)[^\n]*\|\s*(?:tail|head|grep)\b/);
        expect(audit).not.toMatch(/validate-migration-filenames\.sh[^\n]*\|\s*(?:tail|head|grep)\b/);

        // Informational --all sweeps always exit 0 even with hits, so they must report
        // findings via run_informational_audit rather than unconditionally logging pass | 0.
        expect(audit).toContain('run_informational_audit "EntityField Sequence (--all)"');
        expect(audit).toContain('run_informational_audit "spDeleteUnneededEntityFields (--all)"');
        expect(audit).toContain('0 (informational)');

        // Advisory ID-determinism script must isolate GITHUB_OUTPUT/GITHUB_STEP_SUMMARY so hits
        // are reported accurately as findings and appended after the summary table.
        expect(audit).toContain('GITHUB_OUTPUT="$det_gh_out"');
        expect(audit).toContain('GITHUB_STEP_SUMMARY="$det_summary"');
        expect(audit).toContain("grep -qx 'found=true' \"$det_gh_out\"");

        const blocks = extractRunBlocks(audit);
        expect(blocks.length).toBeGreaterThanOrEqual(2);
        for (const block of blocks) {
            const syntax = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' });
            expect(syntax.status, syntax.stderr).toBe(0);
        }
    });

    it('documents pre-clearing changes.yml migration gates against origin/main..origin/next in DEPLOYMENT.md Step 9', () => {
        const doc = readFileSync(DEPLOYMENT_DOC_PATH, 'utf8');
        const step9 = doc.split('### Step 9:')[1]?.split('### Step 10:')[0] ?? '';
        expect(step9).toBeTruthy();

        expect(step9).toContain('origin/main');
        expect(step9).toContain('origin/next');
        expect(step9).toContain('check-migration-entityfield-sequence.mjs "$BASE" "$HEAD"');
        expect(step9).toContain('check-migration-no-prune.mjs "$BASE" "$HEAD"');
        expect(step9).toContain('check-codegen-tail.mjs');
        expect(step9).toContain('migration-gates-audit.yml');
        expect(step9).toMatch(/piping these to `tail` masks/i);
    });
});
