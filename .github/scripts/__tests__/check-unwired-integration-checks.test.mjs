import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditUnwiredIntegrationChecks } from '../check-unwired-integration-checks.mjs';

const tempDirs = [];

function makeFixture({ checkFiles, registryEntries, workflowContent }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-unwired-checks-'));
    tempDirs.push(dir);
    const checksDir = path.join(dir, 'packages', 'IntegrationTests', 'checks');
    fs.mkdirSync(checksDir, { recursive: true });
    for (const f of checkFiles) {
        fs.writeFileSync(path.join(checksDir, f), 'export async function run() { return { passed: true }; }\n');
    }

    const harnessDir = path.join(dir, 'test-harnesses');
    fs.mkdirSync(harnessDir, { recursive: true });
    const regLines = Object.entries(registryEntries)
        .map(([k, v]) => `  ${JSON.stringify(k)}: { file: ${JSON.stringify(v.file)}, tier: ${JSON.stringify(v.tier)}, run: async () => ({ passed: true }) }`)
        .join(',\n');
    fs.writeFileSync(path.join(harnessDir, 'integration.mjs'), `export const CHECK_REGISTRY = {\n${regLines}\n};\n`);

    const wfDir = path.join(dir, '.github', 'workflows');
    fs.mkdirSync(wfDir, { recursive: true });
    if (workflowContent !== null) {
        fs.writeFileSync(path.join(wfDir, 'integration.yml'), workflowContent);
    }
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
});

describe('check-unwired-integration-checks', () => {
    it('passes when all check files are registered and every registered tier is wired in integration.yml', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs', 'beta.check.mjs', 'gamma.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'world' },
                beta: { file: 'beta.check.mjs', tier: 'db' },
                gamma: { file: 'gamma.check.mjs', tier: 'live-api' },
            },
            workflowContent: [
                'steps:',
                '  - run: node test-harnesses/integration.mjs --tier world',
                '  - run: node test-harnesses/integration.mjs --tier db',
                '  - run: node test-harnesses/integration.mjs --tier live-api',
            ].join('\n'),
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(true);
        expect(res.totalFiles).toBe(3);
        expect(res.orphanedFiles).toEqual([]);
        expect(res.missingWorkflowTiers).toEqual([]);
        expect(res.workflowWired).toBe(true);
    });

    it('fails when a registered tier (e.g. db or live-api) is NOT executed in integration.yml', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs', 'beta.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'world' },
                beta: { file: 'beta.check.mjs', tier: 'db' },
            },
            workflowContent: 'steps:\n  - run: node test-harnesses/integration.mjs --tier world\n',
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.missingWorkflowTiers).toEqual(['db']);
        expect(res.workflowWired).toBe(false);
    });

    it('does not treat --list or single --check invocations as full tier execution (Astra R2-03)', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs', 'beta.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'world' },
                beta: { file: 'beta.check.mjs', tier: 'db' },
            },
            workflowContent: [
                'steps:',
                '  - run: node test-harnesses/integration.mjs --list',
                '  - run: node test-harnesses/integration.mjs --check alpha',
            ].join('\n'),
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.missingWorkflowTiers).toEqual(['db', 'world']);
    });

    it('does not treat multiline backslash-continued --list invocation as tier execution (Astra H-02)', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs'],
            registryEntries: { alpha: { file: 'alpha.check.mjs', tier: 'world' } },
            workflowContent: 'steps:\n  - run: |\n      node test-harnesses/integration.mjs \\\n        --list\n',
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.missingWorkflowTiers).toEqual(['world']);
    });

    it('ignores commented-out workflow lines when verifying tier wiring', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'world' },
            },
            workflowContent: 'steps:\n  # - run: node test-harnesses/integration.mjs --tier world\n',
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.missingWorkflowTiers).toEqual(['world']);
    });

    it('fails when an orphaned *.check.mjs file is not registered', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs', 'orphan.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'world' },
            },
            workflowContent: 'steps:\n  - run: node test-harnesses/integration.mjs --tier world\n',
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.orphanedFiles).toEqual(['orphan.check.mjs']);
    });

    it('fails when a registered check declares an invalid tier or missing file', async () => {
        const root = makeFixture({
            checkFiles: ['alpha.check.mjs'],
            registryEntries: {
                alpha: { file: 'alpha.check.mjs', tier: 'bogus' },
                ghost: { file: 'ghost.check.mjs', tier: 'db' },
            },
            workflowContent: 'steps:\n  - run: node test-harnesses/integration.mjs --tier all\n',
        });
        const res = await AuditUnwiredIntegrationChecks(root);
        expect(res.ok).toBe(false);
        expect(res.invalidTiers).toHaveLength(1);
        expect(res.missingFiles).toHaveLength(1);
    });
});
