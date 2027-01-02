/**
 * Raw SQL Server Pool Request Compliance (source guard — #7528 §6, #8668)
 *
 * Scans packages for raw mssql requests, queries and pool creation.
 * Direct calls bypass SQLServerDataProvider.executeSQLCore (and therefore bypass
 * native RLS session stamping, fail-closed `SESSION_CONTEXT` clearing, SQL logging, and pool
 * failure cleanliness).
 *
 * ## Allowlist Policy
 * Only narrow core provider implementations, CodeGen/installer DDL runners, external customer DB
 * drivers, and offline scripts/test harnesses appear in {@link ALLOWLIST_PATH_PREFIXES}. New runtime
 * code must route through the provider's ExecuteSQL. GetDataResolver's read-only
 * ExecuteSQLWithPool fallback stays inside the provider, so the resolver needs no exemption.
 * For a non-SQL API or a necessary session-scoped maintenance operation, document
 * the exception with `// raw-pool-ok: <reason>` on the call or the preceding line.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';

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
    'SQLServerDataProvider/',
    'CodeGenLib/src/Database/',
    'CodeGenLib/src/Misc/system_integrity.ts',
    'MJInstaller/src/adapters/SqlServerAdapter.ts',
    'MJCLI/src/baseline/connection.ts',
    'MJCLI/src/commands/migrate/',
    'MJCLI/src/commands/sql-audit/',
    'OpenApp/Engine/src/install/open-app-metadata-refresh.ts',
    'DBAutoDoc/src/drivers/SQLServerDriver.ts',
    'ExternalDataSources/Providers/SQLServer/src/SQLServerExternalDataSourceDriver.ts',
    'TestingFramework/integration-test-suite/',
    'AI/Vectors/Dupe/scripts/',
    'Actions/Engine/scripts/',
    'MessagingAdapters/scripts/',
    'AI/PredictiveStudio/TruthSuite/',
];

// These entry points create the pools passed to a provider. They may establish a
// connection, but even in these files no raw driver request or query is allowed.
const POOL_SETUP_FILES = new Set([
    'MJServer/src/index.ts',
    'ComponentRegistry/src/Server.ts',
    'AI/A2AServer/src/Server.ts',
    'AI/MCPServer/src/Server.ts',
    'AI/AICLI/src/lib/mj-provider.ts',
    'AI/Vectors/Sync/src/db/db.ts',
    'AI/Vectors/Sync/src/db/dbAI.ts',
    'AI/Vectors/scripts/test-vectorize-entity.ts',
    'AI/Agents/scripts/contextcrush-smoke.ts',
    'AI/Agents/scripts/memory-write-smoke.ts',
    'Actions/Runtime/harness/run-demos.ts',
    'CodeGenLib/src/Config/db-connection.ts',
    'MetadataSync/src/lib/provider-utils.ts',
    'MJCLI/src/commands/artifacts/reclassify.ts',
    'TestingFramework/CLI/src/lib/mj-provider.ts',
    'TestingFramework/testing-integration/src/bootstrap.ts',
]);

// These files call query() on other drivers or the CLI's cross-platform QueryRunner.
// Skip name-based query inference only. An explicit mssql call still fails.
const OTHER_QUERY_FILES = new Set([
    'AI/Vectors/Providers/pgvector/src/models/PgVectorDatabase.ts',
    'DBAutoDoc/src/drivers/MySQLDriver.ts',
    'DBAutoDoc/src/drivers/PostgreSQLDriver.ts',
    'ExternalDataSources/Providers/MySQL/src/MySQLExternalDataSourceDriver.ts',
    'ExternalDataSources/Providers/Postgres/src/PostgresExternalDataSourceDriver.ts',
    'PostgreSQLDataProvider/src/PostgreSQLDataProvider.ts',
    'PostgreSQLDataProvider/src/pgConnectionManager.ts',
    'MJCLI/src/lib/db-preflight.ts',
    'MJCLI/src/lib/pg-preflight/run-for-config.ts',
    'MJCLI/src/lib/pg-rls-bypass-create.ts',
    'MJCLI/src/lib/rls-login-guard.ts',
]);

// Only parse candidates. The AST decides whether a match is executable code.
const CANDIDATE = /\bmssql\b|\bsql\s*[.\[]|[.\[]\s*['"]?(?:request|query|batch)\b/;
const POOL_NAME = /^(?!(?:thePgPool|pgPool|pgClient|roPgPool|pgReadOnlyPool|testClient|codegenTestClient|extendedPool|queryRunner)$)(?:\w*[pP]ool\w*|dataSource|readOnlyDataSource|readWriteDataSource|conn|connection)$/;
const NON_SQL_REQUEST_RECEIVER = /^(?:this|client|_client|Client|http|https|requester|route|transport|nativeLocks|DatasetStamp|apollo|req)$/;
const ALLOW_COMMENT_PATTERN = /\/\/\s*raw-pool-ok:\s*\S/;

interface Violation {
    file: string;
    line: number;
    content: string;
}

function walkTsFiles(dir: string, out: string[]): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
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

interface Bindings {
    namespaces: Set<string>;
    members: Map<string, string>;
    pools: Set<string>;
}

function isMssql(specifier: ts.Node | undefined): boolean {
    return !!specifier && ts.isStringLiteralLike(specifier) && /^mssql(?:\/|$)/.test(specifier.text);
}

function isDriver(expression: ts.Expression, bindings: Bindings): boolean {
    if (ts.isIdentifier(expression)) return bindings.namespaces.has(expression.text);
    if (ts.isAwaitExpression(expression) || ts.isParenthesizedExpression(expression)) return isDriver(expression.expression, bindings);
    return ts.isCallExpression(expression) && isMssql(expression.arguments[0]) &&
        (expression.expression.kind === ts.SyntaxKind.ImportKeyword || expression.expression.getText() === 'require');
}

function recordImports(clause: ts.ImportClause, bindings: Bindings): void {
    if (clause.name) bindings.namespaces.add(clause.name.text);
    const imports = clause.namedBindings;
    if (imports && ts.isNamespaceImport(imports)) bindings.namespaces.add(imports.name.text);
    if (imports && ts.isNamedImports(imports)) {
        for (const item of imports.elements) {
            const member = (item.propertyName ?? item.name).text;
            if (member === 'default') bindings.namespaces.add(item.name.text);
            // A type-only Request must not shadow the global Fetch constructor.
            else if (member === 'ConnectionPool' || !(clause.isTypeOnly || item.isTypeOnly)) {
                bindings.members.set(item.name.text, member);
            }
        }
    }
}

function recordBindings(node: ts.Node, bindings: Bindings): void {
    if (ts.isImportDeclaration(node) && node.importClause && isMssql(node.moduleSpecifier)) {
        recordImports(node.importClause, bindings);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && isMssql(node.moduleReference.expression)) {
        bindings.namespaces.add(node.name.text);
    } else if (ts.isVariableDeclaration(node) && node.initializer && isDriver(node.initializer, bindings)) {
        if (ts.isIdentifier(node.name)) bindings.namespaces.add(node.name.text);
        if (ts.isObjectBindingPattern(node.name)) {
            for (const item of node.name.elements) {
                bindings.members.set(item.name.getText(), (item.propertyName ?? item.name).getText());
            }
        }
    } else if ((ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type && ts.isTypeReferenceNode(node.type)) {
        const name = node.type.typeName;
        if (ts.isIdentifier(name) ? bindings.members.get(name.text) === 'ConnectionPool'
            : name.right.text === 'ConnectionPool' && bindings.namespaces.has(name.left.getText())) {
            bindings.pools.add(node.name.getText());
        }
    }
}

function rawOperation(target: ts.Expression, bindings: Bindings, relPath: string): string | undefined {
    if (ts.isIdentifier(target)) return bindings.members.get(target.text);
    if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
    const method = ts.isPropertyAccessExpression(target) ? target.name.text :
        ts.isStringLiteralLike(target.argumentExpression) ? target.argumentExpression.text : undefined;
    let receiver: ts.Expression = target.expression;
    while (ts.isParenthesizedExpression(receiver) || ts.isNonNullExpression(receiver) || ts.isAsExpression(receiver)) {
        receiver = receiver.expression;
    }
    if (isDriver(receiver, bindings)) return method;
    // Pools passed in from context often have no local mssql import.
    const name = ts.isPropertyAccessExpression(receiver) ? receiver.name.text : receiver.getText();
    if (bindings.pools.has(name)) return method;
    if (method === 'request' && !NON_SQL_REQUEST_RECEIVER.test(name)) return method;
    if ((method === 'query' || method === 'batch') && POOL_NAME.test(name) && !OTHER_QUERY_FILES.has(relPath)) return method;
}

function isViolation(operation: string | undefined, relPath: string): boolean {
    if (operation === 'ConnectionPool' || operation === 'connect') return !POOL_SETUP_FILES.has(relPath);
    return operation === 'Request' || operation === 'request' || operation === 'query' || operation === 'batch';
}

function findRawPoolViolationsInContent(relPath: string, content: string): Violation[] {
    if (!CANDIDATE.test(content) || ALLOWLIST_PATH_PREFIXES.some(prefix =>
        prefix.endsWith('/') ? relPath.startsWith(prefix) : relPath === prefix)) {
        return [];
    }
    const source = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true);
    const bindings: Bindings = { namespaces: new Set(['sql', 'mssql']), members: new Map(), pools: new Set() };
    const violations: Violation[] = [];
    const lines = content.split(/\r?\n/);
    function visit(node: ts.Node): void {
        recordBindings(node, bindings);
        const target = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression :
            ts.isTaggedTemplateExpression(node) ? node.tag : undefined;
        if (target && isViolation(rawOperation(target, bindings, relPath), relPath)) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart());
            if (!ALLOW_COMMENT_PATTERN.test(lines[line]) && !ALLOW_COMMENT_PATTERN.test(lines[line - 1] ?? '')) {
                violations.push({ file: `packages/${relPath}`, line: line + 1, content: lines[line].trim() });
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(source);
    return violations;
}

describe('Raw SQL Server pool.request() / new sql.Request() compliance (#7528 §6, #8668)', () => {
    it('checks hand-written runtime files across packages for raw SQL Server requests and pools', () => {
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
            `Found raw mssql use. Route SQL through the provider's ExecuteSQL instead:\n` +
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

    const resolver = 'MJServer/src/resolvers/GetDataResolver.ts';
    it.each([
        'new sql.Request(pool)',
        'import driver from "mssql"; new driver.Request(pool)',
        'import { default as driver } from "mssql"; new driver["Request"](pool)',
        'import driver = require("mssql"); new driver.Request(pool)',
        'import * as db from "mssql"; new db.ConnectionPool(config)',
        'import { Request as Raw } from "mssql"; new Raw(pool)',
        'import { ConnectionPool as Pool } from "mssql"; new Pool(config)',
        'import { connect as open } from "mssql"; open(config)',
        'import { query as run } from "mssql"; run`select 1`',
        'const db = require("mssql"); db.query("SELECT 1")',
        'const { Request: Raw } = require("mssql"); new Raw(pool)',
        'const db = await import("mssql"); await db.connect(config)',
        'sql.connect(config)',
        'import type { ConnectionPool as Pool } from "mssql"; function run(db: Pool) { db.query(text); }',
        'import sql from "mssql"; function run(client: sql.ConnectionPool) { client.request(); }',
        'context.dataSource!.query<Row>(text)',
        'pool?.request()',
        'this.readOnlyPool.batch(text)',
        'http.request(url); pool.request()',
    ])('rejects direct mssql use in server code: %s', (sample) => {
        expect(findRawPoolViolationsInContent(resolver, sample)).toEqual([
            { file: `packages/${resolver}`, line: 1, content: sample },
        ]);
    });

    it('reports the source line of each call even when aliases or calls span multiple lines', () => {
        const sample = `import { Request as Raw, query as run } from 'mssql';
            new Raw(
                pool);
            run('SELECT 1');
            pool
                .request();`;
        expect(findRawPoolViolationsInContent(resolver, sample).map(hit => hit.line)).toEqual([2, 4, 5]);
    });

    it('keeps GetDataResolver’s provider-mediated read-only fallback and still checks the rest of the file', () => {
        const sample = `const rows = provider
            ? await provider.ExecuteSQL(text)
            : await SQLServerDataProvider.ExecuteSQLWithPool(readOnlyDataSource!, text, undefined, systemUser);
            readOnlyDataSource!.request();`;
        expect(findRawPoolViolationsInContent(resolver, sample).map(hit => hit.line)).toEqual([4]);
    });

    it('ignores type references, comments, quoted examples and unrelated request/query APIs', () => {
        const sample = `import type { Request } from 'mssql';
            let req: Request;
            const url = new Request("https://example.com");
            http.request(url); pgPool.query(text);
            /* new sql.Request(pool) */
            const docs = \`pool.request()\`; // new sql.Request()
            // raw-pool-ok: connection-scoped advisory lock
            dedicatedPool.request();`;
        expect(findRawPoolViolationsInContent(resolver, sample)).toEqual([]);
    });

    it('allows pool construction at server startup without allowing execution there', () => {
        const sample = 'const pool = new sql.ConnectionPool(config);\npool.request();';
        expect(findRawPoolViolationsInContent('MJServer/src/index.ts', sample).map(hit => hit.line)).toEqual([2]);
    });

    it('keeps the allow-list scoped to the provider and exact approved paths', () => {
        const sample = 'new sql.Request(pool)';
        expect(findRawPoolViolationsInContent('SQLServerDataProvider/src/SQLServerDataProvider.ts', sample)).toEqual([]);
        expect(findRawPoolViolationsInContent('MJCLI/src/baseline/connection.ts', sample)).toEqual([]);
        expect(findRawPoolViolationsInContent('MJCLI/src/baseline/connection.ts.copy.ts', sample)).toHaveLength(1);
    });
});
