#!/usr/bin/env node
/**
 * Append-only test ID guard.
 *
 * Scans test metadata JSON files under:
 *   - metadata-optional/integration-test/tests/
 *   - metadata-optional/regression-test/tests/
 *   - metadata/tests/
 *
 * Enforces:
 *   1. Unique canonical test IDs across all scanned files (honoring optional
 *      `.github/scripts/test-ids-duplicate-baseline.json` for pre-existing collisions).
 *   2. Universal ID format `^(?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,}$` (by default legacy Core MJ
 *      IDs `IT\d+[a-z]?` and `T\d{3,}` are also accepted; pass `--strict-universal` to
 *      require universal IDs exclusively).
 *   3. `Status` must match `CK_Test_Status` (`Active`, `Disabled`, or `Pending`). Retiring a test
 *      uses `Status: "Disabled"` with a non-empty `Configuration.deprecatedReason` (and optional
 *      `Configuration.supersededBy`); `Status: "Deprecated"` is rejected because `MJ: Tests.Status`
 *      does not allow it.
 *   4. With `--base <ref>`, compares `<ref>` against the current working tree and fails
 *      closed if any existing test ID is deleted or renamed, or if a newly added test
 *      uses an unrecognized ID format.
 *
 * Pure Node ESM with zero external dependencies.
 *
 * Usage:
 *   node .github/scripts/check-test-ids.mjs [--root <dir>] [--base <git-ref>] [--strict-universal]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const SCAN_DIRS = [
    'metadata-optional/integration-test/tests',
    'metadata-optional/regression-test/tests',
    'metadata/tests',
];

export const DUPLICATE_BASELINE_FILE = '.github/scripts/test-ids-duplicate-baseline.json';
export const ALLOWED_TEST_STATUSES = new Set(['Active', 'Disabled', 'Pending']);
export const UNIVERSAL_ID_RE = /^((?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,})(?:\s|$|-|:)/;
export const LEGACY_ID_RE = /^(IT\d+[a-z]?|T\d{3,})(?:\s|$|-|:)/;

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asConfigObject(raw) {
    if (isPlainObject(raw)) return raw;
    if (typeof raw !== 'string') return null;
    try {
        const parsed = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Extracts a canonical test ID from a test's `fields.Name`.
 * Returns `{ id, kind: 'universal' | 'legacy' }` or `null` when no recognized ID prefix exists.
 */
export function extractTestId(name) {
    if (typeof name !== 'string') return null;
    const trimmed = name.trim();
    const universalMatch = UNIVERSAL_ID_RE.exec(trimmed);
    if (universalMatch) {
        return { id: universalMatch[1], kind: 'universal' };
    }
    const legacyMatch = LEGACY_ID_RE.exec(trimmed);
    if (legacyMatch) {
        return { id: legacyMatch[1], kind: 'legacy' };
    }
    return null;
}

function walkJsonFiles(dir, out = []) {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            walkJsonFiles(full, out);
        } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
            out.push(full);
        }
    }
    return out;
}

function extractRecordsFromJson(raw, relPath, errors) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        errors.push(`Invalid JSON in ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
        return [];
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const records = [];
    for (const item of list) {
        if (!isPlainObject(item) || !isPlainObject(item.fields)) continue;
        const fields = item.fields;
        if (!isNonEmptyString(fields.Name)) continue;
        const primaryKeyId = isPlainObject(item.primaryKey) && isNonEmptyString(item.primaryKey.ID)
            ? item.primaryKey.ID.trim().toLowerCase()
            : null;
        const idInfo = extractTestId(fields.Name);
        records.push({
            file: relPath,
            name: fields.Name.trim(),
            primaryKeyId,
            id: idInfo ? idInfo.id : null,
            idKind: idInfo ? idInfo.kind : null,
            status: typeof fields.Status === 'string' ? fields.Status.trim() : null,
            configuration: asConfigObject(fields.Configuration),
        });
    }
    return records;
}

function loadDuplicateBaseline(rootDir) {
    const baselinePath = join(rootDir, DUPLICATE_BASELINE_FILE);
    if (!existsSync(baselinePath)) return new Set();
    try {
        const parsed = JSON.parse(readFileSync(baselinePath, 'utf8'));
        const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
        return new Set(entries.map((e) => (isPlainObject(e) && typeof e.id === 'string' ? e.id : null)).filter(Boolean));
    } catch {
        return new Set();
    }
}

function scanWorkingTree(rootDir, errors) {
    const records = [];
    for (const relDir of SCAN_DIRS) {
        const absDir = join(rootDir, relDir);
        const files = walkJsonFiles(absDir).sort();
        for (const absFile of files) {
            const relFile = relative(rootDir, absFile).replaceAll('\\', '/');
            records.push(...extractRecordsFromJson(readFileSync(absFile, 'utf8'), relFile, errors));
        }
    }
    return records;
}

function scanGitRef(rootDir, baseRef, errors) {
    let fileListOutput = '';
    try {
        fileListOutput = execFileSync(
            'git',
            ['ls-tree', '-r', '--name-only', baseRef, '--', ...SCAN_DIRS],
            { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        errors.push(`Failed to list files from git ref "${baseRef}": ${detail}`);
        return null;
    }

    const files = fileListOutput
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.endsWith('.json') && basename(line) !== '.mj-sync.json')
        .sort();

    const records = [];
    for (const relFile of files) {
        try {
            const content = execFileSync('git', ['show', `${baseRef}:${relFile}`], {
                cwd: rootDir,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            records.push(...extractRecordsFromJson(content, relFile, errors));
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            errors.push(`Failed to read ${relFile} from git ref "${baseRef}": ${detail}`);
        }
    }
    return records;
}

function checkDuplicates(records, baselineIds, errors) {
    const byId = new Map();
    for (const rec of records) {
        if (!rec.id) continue;
        if (!byId.has(rec.id)) byId.set(rec.id, []);
        byId.get(rec.id).push(rec);
    }

    for (const [id, matches] of byId.entries()) {
        if (matches.length > 1) {
            if (!baselineIds.has(id)) {
                const locations = matches.map((m) => `${m.file} ("${m.name}")`).join(', ');
                errors.push(`Duplicate test ID "${id}": ${locations}`);
            }
        } else if (baselineIds.has(id)) {
            errors.push(`Stale duplicate baseline entry "${id}" in ${DUPLICATE_BASELINE_FILE}: no longer duplicated`);
        }
    }

    for (const id of baselineIds) {
        if (!byId.has(id)) {
            errors.push(`Stale duplicate baseline entry "${id}" in ${DUPLICATE_BASELINE_FILE}: ID not found`);
        }
    }
}

function checkDeprecatedAndFormat(records, strictUniversal, errors) {
    for (const rec of records) {
        if (rec.status === 'Deprecated') {
            errors.push(
                `Invalid Status "Deprecated" in test "${rec.name}" (${rec.file}): MJ: Tests.Status only allows Active, Disabled, or Pending (CK_Test_Status). Use Status: "Disabled" with Configuration.deprecatedReason (and optional Configuration.supersededBy) to retire a test.`
            );
        } else if (rec.status !== null && !ALLOWED_TEST_STATUSES.has(rec.status)) {
            errors.push(
                `Invalid Status "${rec.status}" in test "${rec.name}" (${rec.file}): MJ: Tests.Status only allows Active, Disabled, or Pending (CK_Test_Status).`
            );
        } else if (rec.status === 'Disabled') {
            const reason = rec.configuration?.deprecatedReason;
            if (!isNonEmptyString(reason)) {
                errors.push(
                    `Disabled/retired test "${rec.name}" (${rec.file}) must specify a non-empty Configuration.deprecatedReason (and optional Configuration.supersededBy)`
                );
            }
        }

        if (strictUniversal && rec.idKind !== 'universal') {
            errors.push(
                `Test "${rec.name}" (${rec.file}) does not match universal append-only ID format ^(?:IT|REG|EVAL)-[A-Z0-9]+-\\d{4,}$`
            );
        }
    }
}

function recordFallbackKey(rec) {
    return `${rec.file.replaceAll('\\', '/')}::${rec.name}`;
}

function checkAgainstBase(baseRecords, headRecords, errors) {
    const headIds = new Set(headRecords.map((r) => r.id).filter(Boolean));
    const headByPk = new Map();
    const headByFallback = new Map();
    for (const rec of headRecords) {
        if (rec.primaryKeyId) headByPk.set(rec.primaryKeyId, rec);
        headByFallback.set(recordFallbackKey(rec), rec);
    }

    const basePks = new Set(baseRecords.map((r) => r.primaryKeyId).filter(Boolean));
    const baseIds = new Set(baseRecords.map((r) => r.id).filter(Boolean));
    const baseFallbackKeys = new Set(baseRecords.map(recordFallbackKey));

    // Check every base test record is still present (both ID-prefixed and non-prefixed records).
    for (const baseRec of baseRecords) {
        if (baseRec.primaryKeyId) {
            const headMatch = headByPk.get(baseRec.primaryKeyId);
            if (!headMatch) {
                if (baseRec.id) {
                    errors.push(`Deleted test ID "${baseRec.id}" (${baseRec.file} — "${baseRec.name}")`);
                } else {
                    errors.push(`Deleted test record "${baseRec.name}" (pk ${baseRec.primaryKeyId}, ${baseRec.file})`);
                }
                continue;
            }
            if (baseRec.id) {
                if (headMatch.id !== baseRec.id) {
                    errors.push(
                        `Renamed test ID "${baseRec.id}" -> "${headMatch.id ?? '(none)'}" (${baseRec.file} -> ${headMatch.file})`
                    );
                }
            } else if (headMatch.name !== baseRec.name) {
                errors.push(
                    `Renamed test record "${baseRec.name}" -> "${headMatch.name}" (pk ${baseRec.primaryKeyId}, ${baseRec.file} -> ${headMatch.file})`
                );
            }
        } else if (baseRec.id) {
            if (!headIds.has(baseRec.id)) {
                errors.push(`Deleted or renamed test ID "${baseRec.id}" (${baseRec.file} — "${baseRec.name}")`);
            }
        } else if (!headByFallback.has(recordFallbackKey(baseRec))) {
            errors.push(`Deleted or renamed test record "${baseRec.name}" (${baseRec.file})`);
        }
    }

    // Any brand-new test (not in base by primaryKey, ID, or file+Name fallback) must carry a valid ID format.
    for (const headRec of headRecords) {
        const isExisting =
            (headRec.primaryKeyId && basePks.has(headRec.primaryKeyId)) ||
            (headRec.id && baseIds.has(headRec.id)) ||
            baseFallbackKeys.has(recordFallbackKey(headRec));
        if (!isExisting && !headRec.id) {
            errors.push(
                `New test "${headRec.name}" (${headRec.file}) must start with a valid test ID (e.g., IT-SCOPE-0001, REG-SCOPE-0001, EVAL-SCOPE-0001)`
            );
        }
    }
}

/**
 * Runs the append-only test ID check and returns structured results.
 */
export function checkTestIds({ rootDir = DEFAULT_ROOT, baseRef = null, strictUniversal = false } = {}) {
    const errors = [];
    const baselineIds = loadDuplicateBaseline(rootDir);
    const records = scanWorkingTree(rootDir, errors);

    checkDuplicates(records, baselineIds, errors);
    checkDeprecatedAndFormat(records, strictUniversal, errors);

    let trackedBaseRecords = 0;
    if (baseRef) {
        const baseRecords = scanGitRef(rootDir, baseRef, errors);
        if (baseRecords) {
            trackedBaseRecords = baseRecords.length;
            checkAgainstBase(baseRecords, records, errors);
        }
    }

    return {
        ok: errors.length === 0,
        errors,
        scannedRecords: records.length,
        recognizedIds: records.filter((r) => r.id !== null).length,
        trackedBaseRecords,
    };
}

function parseArgs(argv) {
    let rootDir = DEFAULT_ROOT;
    let baseRef = null;
    let strictUniversal = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--root' && argv[i + 1]) {
            rootDir = resolve(argv[++i]);
        } else if (arg === '--base' && argv[i + 1]) {
            baseRef = argv[++i];
        } else if (arg === '--strict-universal') {
            strictUniversal = true;
        } else {
            throw new Error(`Unknown or incomplete argument: ${arg}`);
        }
    }
    return { rootDir, baseRef, strictUniversal };
}

function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(2);
    }

    const result = checkTestIds(opts);
    if (!result.ok) {
        console.error(`check:test-ids failed (${result.errors.length} problem${result.errors.length === 1 ? '' : 's'}):`);
        for (const error of result.errors) {
            console.error(`  - ${error}`);
        }
        process.exit(1);
    }
    console.log(
        `check:test-ids passed: ${result.scannedRecords} test record(s) scanned, ${result.recognizedIds} canonical ID(s) checked.`
    );
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntryPoint) {
    main();
}
