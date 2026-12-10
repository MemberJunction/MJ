/**
 * Raw SQL Server Pool Request Compliance (source guard — #7528 §6)
 *
 * Scans ALL packages under `packages/` for raw `mssql` `pool.request()` or `new sql.Request(pool)`
 * calls that execute SQL bypassing `SQLServerDataProvider.executeSQLCore` (and therefore bypassing
 * native RLS session stamping, fail-closed `SESSION_CONTEXT` clearing, SQL logging, and pool
 * failure cleanliness).
 *
 * ## Allowlist Policy
 * Only narrow core provider implementations, CodeGen/installer DDL runners, external customer DB
 * drivers, and offline scripts/test harnesses appear in {@link ALLOWLIST_PATH_PREFIXES}. New runtime
 * code MUST route through `SQLServerDataProvider.ExecuteSQL` / `ExecuteSQLBatch` /
 * `ExecuteSQLWithPool` (or, for rare non-entity maintenance DDL, add a `// raw-pool-ok: <reason>`
 * comment directly on or above the call).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const PACKAGES_ROOT = path.resolve(__dirname, '..', '..', '..'); // packages/

const EXCLUDE_PATH_PATTERNS = [
    /\/node_modules\//,
    /\/dist\//,
    /\/generated\//,
    /\/__tests__\//,
    /\.test\.ts$/,
    /\.spec\.ts$/,
    /\.d\.ts$/,
];

/**
 * Narrow path prefixes explicitly permitted to instantiate SQL Server requests directly
 * (core provider internals, DDL migration/CodeGen/installer harnesses, external customer DB drivers,
 * and offline dev/test scripts).
 */
const ALLOWLIST_PATH_PREFIXES: readonly string[] = [
    'SQLServerDataProvider/src/SQLServerDataProvider.ts',
    'SQLServerDataProvider/src/SQLServerTransactionGroup.ts',
    'CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenConnection.ts',
    'CodeGenLib/src/Database/providers/sqlserver/SQLServerCodeGenProvider.ts',
    'MJInstaller/src/adapters/SqlServerAdapter.ts',
    'MJCLI/src/baseline/connection.ts',
    'OpenApp/Engine/src/install/open-app-metadata-refresh.ts',
    'DBAutoDoc/src/drivers/SQLServerDriver.ts',
    'ExternalDataSources/Providers/SQLServer/src/SQLServerExternalDataSourceDriver.ts',
    'TestingFramework/',
    'AI/Vectors/Dupe/scripts/',
    'Actions/Engine/scripts/',
    'MessagingAdapters/scripts/',
    'AI/PredictiveStudio/TruthSuite/',
];

const MSSQL_IMPORT_PATTERN = /(?:from\s+['"]mssql['"]|require\(\s*['"]mssql['"]\s*\))/;
const RAW_MSSQL_REQUEST_PATTERN = /\bnew\s+(?:sql|mssql)\.Request\s*\(/;
const POOL_REQUEST_METHOD_PATTERN = /\.(?:request)\s*\(/;
const NON_SQL_REQUEST_RECEIVER_PATTERN = /\b(?:this|client|_client|http|https|route|transport|nativeLocks|DatasetStamp|apollo|req)\s*\.\s*request\s*\(/;
const ALLOW_COMMENT_PATTERN = /\/\/\s*raw-pool-ok:\s*\S/;

interface Violation {
    file: string;
    line: number;
    content: string;
}

function walkTsFiles(dir: string, out: string[]): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        const normalized = full.split(path.sep).join('/');
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'generated' || entry.name === '__tests__') {
                continue;
            }
            walkTsFiles(full, out);
        } else if (entry.isFile() && full.endsWith('.ts') && !EXCLUDE_PATH_PATTERNS.some((p) => p.test(normalized))) {
            out.push(full);
        }
    }
}

function isCommentOnlyLine(line: string): boolean {
    const trimmed = line.trim();
    return (
        trimmed.startsWith('//') ||
        trimmed.startsWith('/*') ||
        trimmed.startsWith('*')
    );
}

describe('Raw SQL Server pool.request() / new sql.Request() compliance (#7528 §6)', () => {
    it('no non-allowlisted runtime file across packages/ calls pool.request() or new sql.Request() directly', () => {
        const files: string[] = [];
        walkTsFiles(PACKAGES_ROOT, files);
        expect(files.length).toBeGreaterThan(100);

        const violations: Violation[] = [];
        for (const absPath of files) {
            const relPath = path.relative(PACKAGES_ROOT, absPath).split(path.sep).join('/');
            if (ALLOWLIST_PATH_PREFIXES.some((prefix) => relPath === prefix || relPath.startsWith(prefix))) {
                continue;
            }
            const content = fs.readFileSync(absPath, 'utf8');
            if (!MSSQL_IMPORT_PATTERN.test(content) && !RAW_MSSQL_REQUEST_PATTERN.test(content)) {
                continue;
            }
            const lines = content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                if (isCommentOnlyLine(line)) {
                    continue;
                }
                const matchesRawRequest = RAW_MSSQL_REQUEST_PATTERN.test(line);
                const matchesPoolMethod =
                    POOL_REQUEST_METHOD_PATTERN.test(line) && !NON_SQL_REQUEST_RECEIVER_PATTERN.test(line);
                if (!matchesRawRequest && !matchesPoolMethod) {
                    continue;
                }
                const prevLine = i > 0 ? lines[i - 1] : '';
                if (ALLOW_COMMENT_PATTERN.test(line) || ALLOW_COMMENT_PATTERN.test(prevLine)) {
                    continue;
                }
                violations.push({
                    file: `packages/${relPath}`,
                    line: i + 1,
                    content: line.trim(),
                });
            }
        }

        expect(
            violations,
            `Found raw SQL Server pool.request() / new sql.Request() bypassing SQLServerDataProvider.executeSQLCore:\n` +
                violations.map((v) => `  ${v.file}:${v.line}: ${v.content}`).join('\n')
        ).toEqual([]);
    });
});
