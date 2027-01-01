#!/usr/bin/env node
/**
 * Guard ensuring ZERO orphaned `packages/IntegrationTests/checks/*.check.mjs` files
 * and verifying EVERY registered tier (`world`, `db`, `live-api`) is actively executed in CI.
 *
 * Every `*.check.mjs` file under `packages/IntegrationTests/checks/` MUST be:
 *   1. Registered in `test-harnesses/integration.mjs` (`CHECK_REGISTRY`) with a valid tier.
 *   2. Covered by an active CI invocation in `.github/workflows/integration.yml` that executes
 *      its tier (`--tier world`, `--tier db`, `--tier live-api`, or `--tier all`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VALID_TIERS = new Set(['world', 'db', 'live-api']);

function detectWiredTiers(workflowText) {
    const wired = new Set();
    // H-02: Join backslash-continued multiline shell commands before evaluating tier arguments
    const logicalText = workflowText.replace(/\\\r?\n[ \t]*/g, ' ');
    const lines = logicalText.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        const cmdMatch = line.match(/node\s+test-harnesses\/integration\.mjs\b([^;&|]*)/);
        if (!cmdMatch) {
            continue;
        }
        const argsStr = cmdMatch[1] || '';
        // R2-03: --list or single --check invocations do NOT satisfy full tier execution
        if (/--list\b|--check(?:=|\s+)/.test(argsStr)) {
            continue;
        }
        const tierMatch = argsStr.match(/--tier(?:=|\s+)(world|db|live-api|all)\b/);
        const tier = tierMatch ? tierMatch[1] : 'all';
        if (tier === 'all') {
            for (const t of VALID_TIERS) wired.add(t);
        } else {
            wired.add(tier);
        }
    }
    return wired;
}

export async function AuditUnwiredIntegrationChecks(repoRoot = DEFAULT_ROOT) {
    const checksDir = path.join(repoRoot, 'packages', 'IntegrationTests', 'checks');
    const harnessPath = path.join(repoRoot, 'test-harnesses', 'integration.mjs');
    const workflowPath = path.join(repoRoot, '.github', 'workflows', 'integration.yml');

    const errors = [];
    if (!fs.existsSync(checksDir)) {
        return {
            ok: false,
            totalFiles: 0,
            registeredCount: 0,
            orphanedFiles: [],
            missingFiles: [],
            invalidTiers: [],
            missingWorkflowTiers: [],
            workflowWired: false,
            errors: [`Checks directory not found: ${checksDir}`],
        };
    }

    const diskFiles = fs
        .readdirSync(checksDir)
        .filter((f) => f.endsWith('.check.mjs'))
        .sort();

    if (!fs.existsSync(harnessPath)) {
        return {
            ok: false,
            totalFiles: diskFiles.length,
            registeredCount: 0,
            orphanedFiles: diskFiles,
            missingFiles: [],
            invalidTiers: [],
            missingWorkflowTiers: [],
            workflowWired: false,
            errors: [`Harness not found: ${harnessPath}`],
        };
    }

    const mod = await import(`${pathToFileURL(harnessPath).href}?t=${Date.now()}`);
    const registry = mod.CHECK_REGISTRY;
    if (!registry || typeof registry !== 'object') {
        errors.push(`test-harnesses/integration.mjs must export CHECK_REGISTRY`);
        return {
            ok: false,
            totalFiles: diskFiles.length,
            registeredCount: 0,
            orphanedFiles: diskFiles,
            missingFiles: [],
            invalidTiers: [],
            missingWorkflowTiers: [],
            workflowWired: false,
            errors,
        };
    }

    const registeredFiles = new Set();
    const registeredTiers = new Set();
    const invalidTiers = [];
    const missingFiles = [];

    for (const [checkName, entry] of Object.entries(registry)) {
        if (!entry || typeof entry.file !== 'string' || !entry.file.endsWith('.check.mjs')) {
            errors.push(`Registry entry '${checkName}' is missing a valid 'file' (*.check.mjs)`);
            continue;
        }
        registeredFiles.add(entry.file);
        if (!VALID_TIERS.has(entry.tier)) {
            invalidTiers.push(`${checkName} (tier=${String(entry.tier)})`);
        } else {
            registeredTiers.add(entry.tier);
        }
        if (!fs.existsSync(path.join(checksDir, entry.file))) {
            missingFiles.push(`${checkName} -> ${entry.file}`);
        }
        if (Array.isArray(entry.dependsOn)) {
            for (const dep of entry.dependsOn) {
                if (!registry[dep]) {
                    errors.push(`Registry entry '${checkName}' depends on unknown check '${dep}'`);
                } else if (registry[dep].tier !== entry.tier) {
                    errors.push(`Registry entry '${checkName}' (tier=${entry.tier}) depends on cross-tier check '${dep}' (tier=${registry[dep].tier})`);
                }
            }
        }
    }
    if (typeof mod.ResolveExecutionOrder === 'function') {
        try {
            mod.ResolveExecutionOrder(Object.keys(registry), registry);
        } catch (err) {
            errors.push(`CHECK_REGISTRY dependency graph invalid: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    const orphanedFiles = diskFiles.filter((f) => !registeredFiles.has(f));
    if (orphanedFiles.length > 0) {
        errors.push(`Orphaned *.check.mjs files not registered in test-harnesses/integration.mjs: ${orphanedFiles.join(', ')}`);
    }
    if (missingFiles.length > 0) {
        errors.push(`Registered checks pointing to missing files: ${missingFiles.join(', ')}`);
    }
    if (invalidTiers.length > 0) {
        errors.push(`Registered checks with invalid tier (must be world|db|live-api): ${invalidTiers.join(', ')}`);
    }

    const wiredTiers = fs.existsSync(workflowPath)
        ? detectWiredTiers(fs.readFileSync(workflowPath, 'utf8'))
        : new Set();
    const missingWorkflowTiers = [...registeredTiers].filter((t) => !wiredTiers.has(t)).sort();
    const workflowWired = missingWorkflowTiers.length === 0 && registeredTiers.size > 0;
    if (!workflowWired) {
        errors.push(
            `.github/workflows/integration.yml is missing active test-harnesses/integration.mjs execution for tier(s): ${missingWorkflowTiers.join(', ') || '(none)'}`
        );
    }

    return {
        ok: errors.length === 0,
        totalFiles: diskFiles.length,
        registeredCount: Object.keys(registry).length,
        orphanedFiles,
        missingFiles,
        invalidTiers,
        missingWorkflowTiers,
        workflowWired,
        errors,
    };
}

async function main() {
    const result = await AuditUnwiredIntegrationChecks(DEFAULT_ROOT);
    if (!result.ok) {
        console.error('check-unwired-integration-checks FAILED:');
        for (const err of result.errors) {
            console.error(`  - ${err}`);
        }
        process.exit(1);
    }
    console.log(
        `check-unwired-integration-checks passed: ${result.totalFiles}/${result.totalFiles} *.check.mjs files registered across ${result.registeredCount} harness entries and all tiers wired in integration.yml`
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    await main();
}
