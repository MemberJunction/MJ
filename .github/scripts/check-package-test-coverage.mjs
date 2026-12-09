#!/usr/bin/env node
/**
 * check-package-test-coverage.mjs
 *
 * Scans workspace packages under `packages/` and flags silent test loopholes:
 *   - MISSING_TEST_SCRIPT: package declares no `scripts.test`
 *   - ECHO_STUB_TEST_SCRIPT: `scripts.test` is a no-op stub (`echo ...`, `true`, `:`, `exit 0`)
 *   - ZERO_TEST_FILES (optional `--check-test-files`): test runner configured, but 0 test files found
 *
 * Packages matching the explicit allowlist (default: `@mj-fixture/*` fixture-only packages)
 * are exempt and reported transparently.
 *
 * Usage:
 *   node .github/scripts/check-package-test-coverage.mjs [--root <dir>] [--strict] [--check-test-files] [--json]
 *
 * Exit codes:
 *   0 = clean (or non-strict report-only mode)
 *   1 = violations found in --strict mode
 *   2 = usage/IO error
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Packages explicitly exempt from shipping a unit test suite (test fixtures only). */
export const DEFAULT_ALLOWLIST_PATTERNS = [
    /^@mj-fixture\//,
];

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.turbo', 'coverage', '.angular']);

/**
 * Determine whether a package name is explicitly allowlisted.
 *
 * @param {string} packageName
 * @param {RegExp[]} [patterns]
 * @returns {boolean}
 */
export function IsAllowlistedPackage(packageName, patterns = DEFAULT_ALLOWLIST_PATTERNS) {
    return patterns.some((re) => re.test(packageName));
}

/**
 * Classify a package.json `scripts.test` string.
 *
 * @param {string | undefined} testScript
 * @returns {{ kind: 'missing' | 'echo-stub' | 'vitest' | 'jest' | 'node-test' | 'custom', script: string }}
 */
export function ClassifyPackageTestScript(testScript) {
    if (typeof testScript !== 'string' || testScript.trim().length === 0) {
        return { kind: 'missing', script: '' };
    }
    const normalized = testScript.trim();

    // Detect silent no-op stubs: `echo ...`, `echo ... && exit 0`, `true`, `:`, `exit 0`
    if (
        /^(?:echo\b.*|printf\b.*)(?:\s*&&\s*(?:exit\s+0|true))?$/i.test(normalized) ||
        /^(?:exit\s+0|true|:)$/i.test(normalized)
    ) {
        return { kind: 'echo-stub', script: normalized };
    }

    if (/\bvitest\b/i.test(normalized)) {
        return { kind: 'vitest', script: normalized };
    }
    if (/\bjest\b/i.test(normalized)) {
        return { kind: 'jest', script: normalized };
    }
    if (/\bnode\s+--test\b/i.test(normalized)) {
        return { kind: 'node-test', script: normalized };
    }
    return { kind: 'custom', script: normalized };
}

/**
 * Recursively find all package.json files under a directory.
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function FindPackageJsonFiles(dir) {
    const found = [];
    if (!existsSync(dir)) return found;

    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            found.push(...FindPackageJsonFiles(fullPath));
        } else if (entry.isFile() && entry.name === 'package.json') {
            found.push(fullPath);
        }
    }
    return found.sort();
}

/**
 * Check whether a package directory contains at least one *.test.* or *.spec.* file.
 *
 * @param {string} pkgDir
 * @returns {boolean}
 */
export function HasTestFiles(pkgDir) {
    const stack = [pkgDir];
    while (stack.length > 0) {
        const current = stack.pop();
        let entries;
        try {
            entries = readdirSync(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const fullPath = join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(fullPath);
            } else if (entry.isFile() && /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Scan all packages under `packagesDir` and return structured findings.
 *
 * @param {string} packagesDir
 * @param {{ checkTestFiles?: boolean, allowlistPatterns?: RegExp[], repoRoot?: string }} [opts]
 */
export function ScanPackages(packagesDir, opts = {}) {
    const repoRoot = opts.repoRoot ?? REPO_ROOT;
    const allowlistPatterns = opts.allowlistPatterns ?? DEFAULT_ALLOWLIST_PATTERNS;
    const files = FindPackageJsonFiles(packagesDir);

    const summary = {
        totalPackages: 0,
        allowlisted: [],
        runners: { vitest: 0, jest: 0, 'node-test': 0, custom: 0 },
        violations: [],
    };

    for (const filePath of files) {
        const pkgDir = dirname(filePath);
        const relPath = relative(repoRoot, pkgDir).replace(/\\/g, '/');
        const pkg = JSON.parse(readFileSync(filePath, 'utf8'));
        const name = pkg.name || relPath;
        summary.totalPackages += 1;

        if (IsAllowlistedPackage(name, allowlistPatterns)) {
            summary.allowlisted.push({ name, path: relPath });
            continue;
        }

        const classification = ClassifyPackageTestScript(pkg.scripts?.test);
        if (classification.kind === 'missing') {
            summary.violations.push({
                code: 'MISSING_TEST_SCRIPT',
                name,
                path: relPath,
                script: '',
                message: `${name} (${relPath}) has no scripts.test`,
            });
            continue;
        }
        if (classification.kind === 'echo-stub') {
            summary.violations.push({
                code: 'ECHO_STUB_TEST_SCRIPT',
                name,
                path: relPath,
                script: classification.script,
                message: `${name} (${relPath}) uses a no-op stub scripts.test: "${classification.script}"`,
            });
            continue;
        }

        summary.runners[classification.kind] = (summary.runners[classification.kind] ?? 0) + 1;

        if (opts.checkTestFiles && !HasTestFiles(pkgDir)) {
            summary.violations.push({
                code: 'ZERO_TEST_FILES',
                name,
                path: relPath,
                script: classification.script,
                message: `${name} (${relPath}) configures "${classification.script}" but has 0 *.test.*/*.spec.* files`,
            });
        }
    }

    return summary;
}

/**
 * Format scan summary as concise human-readable report.
 *
 * @param {ReturnType<typeof ScanPackages>} summary
 */
export function FormatCoverageReport(summary) {
    const lines = [
        `Scanned ${summary.totalPackages} workspace package(s): ` +
        `vitest=${summary.runners.vitest}, jest=${summary.runners.jest}, ` +
        `node-test=${summary.runners['node-test']}, custom=${summary.runners.custom}, ` +
        `allowlisted=${summary.allowlisted.length}, violations=${summary.violations.length}`,
    ];
    for (const v of summary.violations) {
        lines.push(`  [${v.code}] ${v.message}`);
    }
    return lines.join('\n');
}

function main() {
    const args = process.argv.slice(2);
    let root = join(REPO_ROOT, 'packages');
    let strict = false;
    let checkTestFiles = false;
    let json = false;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--strict') strict = true;
        else if (arg === '--check-test-files') checkTestFiles = true;
        else if (arg === '--json') json = true;
        else if (arg === '--root' && i + 1 < args.length) root = resolve(args[++i]);
        else if (arg.startsWith('--root=')) root = resolve(arg.slice('--root='.length));
        else {
            console.error(`::error::check-package-test-coverage: unknown argument "${arg}"`);
            process.exit(2);
        }
    }

    const summary = ScanPackages(root, { checkTestFiles });
    if (json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log(FormatCoverageReport(summary));
    }

    if (summary.violations.length > 0) {
        if (strict) {
            console.error(`::error::Package test coverage guard found ${summary.violations.length} violation(s).`);
            process.exit(1);
        } else {
            console.warn(`::warning::Package test coverage guard found ${summary.violations.length} violation(s) (report-only mode; pass --strict to fail).`);
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
