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
    'CodeGenLib/src/Database/',
    'CodeGenLib/src/Misc/system_integrity.ts',
    'MJInstaller/src/adapters/SqlServerAdapter.ts',
    'MJCLI/src/baseline/connection.ts',
    'MJCLI/src/commands/migrate/',
    'MJCLI/src/commands/sql-audit/',
    'OpenApp/Engine/src/install/open-app-metadata-refresh.ts',
    'DBAutoDoc/src/drivers/',
    'ExternalDataSources/Providers/',
    'AI/Vectors/Providers/pgvector/src/models/PgVectorDatabase.ts',
    'TestingFramework/',
    'AI/Vectors/Dupe/scripts/',
    'Actions/Engine/scripts/',
    'MessagingAdapters/scripts/',
    'AI/PredictiveStudio/TruthSuite/',
];

const MSSQL_IMPORT_PATTERN = /(?:from\s+['"]mssql['"]|require\(\s*['"]mssql['"]\s*\))/;
const NAMED_MSSQL_REQUEST_IMPORT_PATTERN =
    /(?:import\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\bRequest(?:\s+as\s+(\w+))?[^}]*\}\s+from\s+['"]mssql['"]|(?:const|let|var)\s+\{[^}]*\bRequest(?:\s*:\s*(\w+))?[^}]*\}\s*=\s*require\(\s*['"]mssql['"]\s*\))/;
const RAW_MSSQL_REQUEST_PATTERN = /\bnew\s+(?:sql|mssql)\.Request\s*\(/;
const POOL_REQUEST_METHOD_PATTERN = /\.(?:request)\s*\(/;
const POOL_QUERY_METHOD_PATTERN =
    /\b(?!(?:thePgPool|pgPool|pgClient|roPgPool|pgReadOnlyPool|testClient|codegenTestClient|extendedPool|queryRunner)\b)(?:\w*[pP]ool\w*|dataSource|readOnlyDataSource|readWriteDataSource|conn|connection)\s*\.\s*query\s*(?:\(|`)/;
const NON_SQL_REQUEST_RECEIVER_PATTERN =
    /\b(?:this|client|_client|Client|http|https|requester|route|transport|nativeLocks|DatasetStamp|apollo|req)\s*\.\s*request\s*\(/;
const ALLOW_COMMENT_PATTERN = /\/\/\s*raw-pool-ok:\s*\S/;

function extractDirectMssqlRequestConstructorNames(content: string): string[] {
    const names = new Set<string>();
    const match = NAMED_MSSQL_REQUEST_IMPORT_PATTERN.exec(content);
    if (match) {
        const localName = (match[1] ?? match[2] ?? 'Request').trim();
        if (localName.length > 0) {
            names.add(localName);
        }
    }
    return [...names];
}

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

function stripQuotedStringLiterals(line: string): string {
    return line.replace(/'(?:\\.|''|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "''");
}

function isCommentOnlyLine(line: string): boolean {
    const trimmed = line.trim();
    return (
        trimmed.startsWith('//') ||
        trimmed.startsWith('/*') ||
        trimmed.startsWith('*')
    );
}

export function findRawPoolViolationsInContent(relPath: string, content: string): Violation[] {
    if (ALLOWLIST_PATH_PREFIXES.some((prefix) => relPath === prefix || relPath.startsWith(prefix))) {
        return [];
    }
    const directRequestNames = extractDirectMssqlRequestConstructorNames(content);
    const directRequestPatterns = directRequestNames.map(
        (name) => new RegExp(`\\bnew\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`)
    );
    const violations: Violation[] = [];
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (isCommentOnlyLine(line)) {
            continue;
        }
        const codeLine = stripQuotedStringLiterals(line);
        const matchesRawRequest =
            RAW_MSSQL_REQUEST_PATTERN.test(codeLine) || directRequestPatterns.some((re) => re.test(codeLine));
        const matchesPoolMethod =
            (POOL_REQUEST_METHOD_PATTERN.test(codeLine) && !NON_SQL_REQUEST_RECEIVER_PATTERN.test(codeLine)) ||
            POOL_QUERY_METHOD_PATTERN.test(codeLine);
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
    return violations;
}

describe('Raw SQL Server pool.request() / new sql.Request() compliance (#7528 §6)', () => {
    it('no non-allowlisted runtime file across packages/ calls pool.request() or new sql.Request() directly', () => {
        const files: string[] = [];
        walkTsFiles(PACKAGES_ROOT, files);
        expect(files.length).toBeGreaterThan(100);

        const violations: Violation[] = [];
        for (const absPath of files) {
            const relPath = path.relative(PACKAGES_ROOT, absPath).split(path.sep).join('/');
            const content = fs.readFileSync(absPath, 'utf8');
            violations.push(...findRawPoolViolationsInContent(relPath, content));
        }

        expect(
            violations,
            `Found raw SQL Server pool.request() / new sql.Request() bypassing SQLServerDataProvider.executeSQLCore:\n` +
                violations.map((v) => `  ${v.file}:${v.line}: ${v.content}`).join('\n')
        ).toEqual([]);
    });

    it('detects unannotated pool.request() and pool.query() even when a file does not import mssql', () => {
        const sampleNoMssqlImport = `
            export async function leak(dedicatedPool: { request(): unknown; query(sql: string): unknown }) {
                const req = dedicatedPool.request();
                await dedicatedPool.query('SELECT 1');
                return req;
            }
        `;
        const hits = findRawPoolViolationsInContent('SomeRuntimePkg/src/leaky.ts', sampleNoMssqlImport);
        expect(hits.map((h) => h.line)).toEqual([3, 4]);
    });
});
