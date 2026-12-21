#!/usr/bin/env node
/**
 * PostgreSQL stored-query parity guard for `metadata/queries/`.
 *
 * Verifies that every MJ stored query defining `fields.SQL` has a matching
 * PostgreSQL variant wired via `relatedEntities["MJ: Query SQLs"]`
 * (`SQLDialectID: "@lookup:MJ: SQL Dialects.PlatformKey=postgresql"`), that the
 * referenced `.pg.sql` file exists and contains SQL, that no orphaned `.pg.sql`
 * files exist on disk, and that `.pg.sql` files do not contain obvious T-SQL
 * outside comments, string literals, or Nunjucks template expressions.
 *
 * Scope:
 *   - The check starts from the query JSON files. A `.sql` file that no query
 *     JSON references is not examined.
 *   - The T-SQL scan is a pattern list. It proves that the variant exists and
 *     has none of the listed constructs. It does not prove that the SQL runs
 *     on PostgreSQL or returns the same rows as the SQL Server version.
 *
 * Usage:
 *   node scripts/check-pg-query-parity.mjs              # check metadata/queries/
 *   node scripts/check-pg-query-parity.mjs --self-test  # run built-in fixture tests
 *
 * Exit codes:
 *   0 = clean (or all self-tests passed)
 *   1 = parity violation(s) found (or self-test failed)
 *   2 = usage error
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_QUERIES_DIR = resolve(__dirname, '..', 'metadata', 'queries');

const PG_DIALECT_RE = /PlatformKey\s*=\s*postgresql\b/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Common T-SQL constructs that are invalid in PostgreSQL. The list is not complete.
 * Evaluated against SQL with comments, string literals, dollar-quoted strings,
 * and Nunjucks template tags stripped.
 */
const TSQL_PATTERNS = [
    {
        name: 'T-SQL bracketed identifier ([name])',
        test(strippedSql) {
            const hits = [];
            const re = /\[[A-Za-z_][A-Za-z0-9_ ]*\]/g;
            let m;
            while ((m = re.exec(strippedSql)) !== null) {
                const before = strippedSql.slice(Math.max(0, m.index - 16), m.index);
                // Ignore PostgreSQL ARRAY[col] constructor syntax.
                if (/\bARRAY\s*$/i.test(before)) {
                    continue;
                }
                // A bracket directly after an expression is a PostgreSQL array subscript:
                // (expr)[i], col[i], "Col"[i], arr[i][j].
                if (/[\w)\]"]$/.test(before)) {
                    continue;
                }
                hits.push({ index: m.index, match: m[0] });
            }
            return hits;
        },
    },
    { name: 'SELECT TOP', re: /\bSELECT\s+(?:DISTINCT\s+)?TOP\s*(?:\(|\d)/gi },
    { name: 'ISNULL()', re: /\bISNULL\s*\(/gi },
    { name: 'GETUTCDATE()', re: /\bGETUTCDATE\s*\(/gi },
    { name: 'GETDATE()', re: /\bGETDATE\s*\(/gi },
    { name: 'DATEADD()', re: /\bDATEADD\s*\(/gi },
    { name: 'DATEDIFF()', re: /\bDATEDIFF\s*\(/gi },
    { name: 'TRY_CONVERT()', re: /\bTRY_CONVERT\s*\(/gi },
    { name: 'TRY_CAST()', re: /\bTRY_CAST\s*\(/gi },
    { name: 'CONVERT()', re: /\bCONVERT\s*\(/gi },
    { name: 'FOR JSON PATH/AUTO', re: /\bFOR\s+JSON\s+(?:PATH|AUTO)\b/gi },
    { name: 'SQL Server table hint (WITH (NOLOCK/UPDLOCK/...))', re: /\bWITH\s*\(\s*(?:NOLOCK|UPDLOCK|HOLDLOCK|ROWLOCK)\b/gi },
    { name: 'NVARCHAR type', re: /\bNVARCHAR\b/gi },
    { name: 'UNIQUEIDENTIFIER type', re: /\bUNIQUEIDENTIFIER\b/gi },
    { name: 'IIF()', re: /\bIIF\s*\(/gi },
    { name: 'LEN()', re: /\bLEN\s*\(/gi },
    { name: 'NEWID()', re: /\bNEWID\s*\(/gi },
    { name: 'CHARINDEX()', re: /\bCHARINDEX\s*\(/gi },
    { name: 'CROSS/OUTER APPLY', re: /\b(?:CROSS|OUTER)\s+APPLY\b/gi },
];

/**
 * Replaces comments, single-quoted strings, PostgreSQL dollar-quoted strings,
 * and Nunjucks template blocks with spaces while preserving newlines so line
 * numbers remain accurate for diagnostics.
 */
export function stripSqlCommentsAndStrings(sql) {
    let out = '';
    let i = 0;

    const pushSpacesPreservingNewlines = (text) => {
        for (let k = 0; k < text.length; k++) {
            out += text[k] === '\n' ? '\n' : ' ';
        }
    };

    while (i < sql.length) {
        // Line comment: -- ... \n
        if (sql[i] === '-' && sql[i + 1] === '-') {
            const start = i;
            while (i < sql.length && sql[i] !== '\n') i++;
            pushSpacesPreservingNewlines(sql.slice(start, i));
            continue;
        }

        // Block comment: /* ... */
        if (sql[i] === '/' && sql[i + 1] === '*') {
            const start = i;
            i += 2;
            while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
            if (i < sql.length) i += 2;
            pushSpacesPreservingNewlines(sql.slice(start, i));
            continue;
        }

        // Single-quoted string literal: '...' with '' escape
        if (sql[i] === "'") {
            const start = i;
            i++;
            while (i < sql.length) {
                if (sql[i] === "'" && sql[i + 1] === "'") {
                    i += 2;
                    continue;
                }
                if (sql[i] === "'") {
                    i++;
                    break;
                }
                i++;
            }
            pushSpacesPreservingNewlines(sql.slice(start, i));
            continue;
        }

        // PostgreSQL dollar-quoted string literal: $$...$$ or $tag$...$tag$
        if (sql[i] === '$') {
            const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
            if (tagMatch) {
                const tag = tagMatch[0];
                const start = i;
                i += tag.length;
                const endIdx = sql.indexOf(tag, i);
                i = endIdx === -1 ? sql.length : endIdx + tag.length;
                pushSpacesPreservingNewlines(sql.slice(start, i));
                continue;
            }
        }

        // Nunjucks template expression/block/comment: {{ ... }}, {% ... %}, {# ... #}
        if (sql[i] === '{' && (sql[i + 1] === '{' || sql[i + 1] === '%' || sql[i + 1] === '#')) {
            const close = sql[i + 1] === '{' ? '}}' : sql[i + 1] === '%' ? '%}' : '#}';
            const start = i;
            i += 2;
            const endIdx = sql.indexOf(close, i);
            i = endIdx === -1 ? sql.length : endIdx + close.length;
            pushSpacesPreservingNewlines(sql.slice(start, i));
            continue;
        }

        out += sql[i++];
    }

    return out;
}

function lineNumberAt(text, index) {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i++) {
        if (text[i] === '\n') line++;
    }
    return line;
}

/**
 * Scans a PostgreSQL query text for T-SQLisms outside comments and string literals.
 */
export function findTSqlisms(sql) {
    const stripped = stripSqlCommentsAndStrings(sql);
    const findings = [];

    for (const pattern of TSQL_PATTERNS) {
        if (pattern.test) {
            for (const hit of pattern.test(stripped)) {
                findings.push({
                    rule: pattern.name,
                    match: hit.match,
                    line: lineNumberAt(stripped, hit.index),
                });
            }
            continue;
        }

        pattern.re.lastIndex = 0;
        let m;
        while ((m = pattern.re.exec(stripped)) !== null) {
            findings.push({
                rule: pattern.name,
                match: m[0],
                line: lineNumberAt(stripped, m.index),
            });
        }
    }

    return findings;
}

function walkFiles(dir, predicate, results = []) {
    if (!existsSync(dir)) return results;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            walkFiles(fullPath, predicate, results);
        } else if (predicate(entry.name, fullPath)) {
            results.push(fullPath);
        }
    }
    return results;
}

function normalizeRel(root, absPath) {
    return relative(root, absPath).split('\\').join('/');
}

/**
 * Validates PostgreSQL query parity across a `metadata/queries` directory.
 */
export function checkQueriesDirectory(queriesDir = DEFAULT_QUERIES_DIR) {
    const errors = [];
    const referencedPgFiles = new Set();
    let queryCount = 0;
    let pgVariantCount = 0;

    if (!existsSync(queriesDir)) {
        return {
            errors: [`Queries directory does not exist: ${queriesDir}`],
            queryCount: 0,
            pgVariantCount: 0,
            pgFilesOnDisk: 0,
        };
    }

    const jsonFiles = walkFiles(
        queriesDir,
        (name) => name.endsWith('.json') && name !== '.mj-sync.json'
    ).sort();

    for (const jsonPath of jsonFiles) {
        const relJson = normalizeRel(queriesDir, jsonPath);
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
        } catch (err) {
            errors.push(`${relJson}: invalid JSON (${err.message})`);
            continue;
        }

        const records = Array.isArray(parsed) ? parsed : [parsed];
        for (let idx = 0; idx < records.length; idx++) {
            const record = records[idx];
            if (!record || typeof record !== 'object') continue;
            const fields = record.fields;
            if (!fields || typeof fields.SQL !== 'string' || fields.SQL.trim() === '') continue;

            queryCount++;
            const queryName = fields.Name || `#${idx}`;
            const label = `${relJson} (${queryName})`;

            // Verify referenced base SQL file exists if @file: is used.
            if (fields.SQL.startsWith('@file:')) {
                const baseSqlPath = resolve(dirname(jsonPath), fields.SQL.slice('@file:'.length));
                if (!existsSync(baseSqlPath)) {
                    errors.push(`${label}: base SQL file missing: ${fields.SQL}`);
                }
            }

            const querySqls = record.relatedEntities?.['MJ: Query SQLs'];
            const pgEntries = Array.isArray(querySqls)
                ? querySqls.filter((entry) => typeof entry?.fields?.SQLDialectID === 'string' && PG_DIALECT_RE.test(entry.fields.SQLDialectID))
                : [];

            if (pgEntries.length === 0) {
                errors.push(
                    `${label}: missing PostgreSQL entry in relatedEntities["MJ: Query SQLs"] (expected SQLDialectID with PlatformKey=postgresql)`
                );
                continue;
            }

            for (const pgEntry of pgEntries) {
                pgVariantCount++;

                if (!pgEntry.primaryKey?.ID || !UUID_RE.test(pgEntry.primaryKey.ID)) {
                    errors.push(`${label}: PostgreSQL MJ: Query SQLs entry must have a valid UUID primaryKey.ID`);
                }

                if (pgEntry.fields?.QueryID !== '@parent:ID') {
                    errors.push(`${label}: PostgreSQL MJ: Query SQLs entry must set fields.QueryID to "@parent:ID"`);
                }

                const pgSqlRef = pgEntry.fields?.SQL;
                if (typeof pgSqlRef !== 'string' || pgSqlRef.trim() === '') {
                    errors.push(`${label}: PostgreSQL MJ: Query SQLs entry is missing fields.SQL`);
                    continue;
                }

                let pgSqlContent;
                let pgSqlSource;
                if (pgSqlRef.startsWith('@file:')) {
                    const relRef = pgSqlRef.slice('@file:'.length);
                    if (!relRef.endsWith('.pg.sql')) {
                        errors.push(`${label}: PostgreSQL SQL @file reference must end with .pg.sql (got "${pgSqlRef}")`);
                    }
                    const pgFilePath = resolve(dirname(jsonPath), relRef);
                    referencedPgFiles.add(pgFilePath);
                    pgSqlSource = normalizeRel(queriesDir, pgFilePath);

                    if (!existsSync(pgFilePath)) {
                        errors.push(`${label}: referenced PostgreSQL file does not exist: ${pgSqlRef}`);
                        continue;
                    }
                    pgSqlContent = readFileSync(pgFilePath, 'utf8');
                } else {
                    pgSqlSource = `${label} [inline PG SQL]`;
                    pgSqlContent = pgSqlRef;
                }

                if (stripSqlCommentsAndStrings(pgSqlContent).trim() === '') {
                    errors.push(`${pgSqlSource}: PostgreSQL SQL has no executable statements (empty or comments only)`);
                    continue;
                }

                const tsqlFindings = findTSqlisms(pgSqlContent);
                for (const finding of tsqlFindings) {
                    errors.push(`${pgSqlSource}:${finding.line}: T-SQLism detected (${finding.rule}): ${finding.match}`);
                }
            }
        }
    }

    // Detect orphaned .pg.sql files anywhere under queriesDir.
    const pgFilesOnDisk = walkFiles(queriesDir, (name) => name.endsWith('.pg.sql')).sort();
    for (const pgFilePath of pgFilesOnDisk) {
        if (!referencedPgFiles.has(pgFilePath)) {
            errors.push(
                `${normalizeRel(queriesDir, pgFilePath)}: orphaned .pg.sql file not referenced by any query JSON in relatedEntities["MJ: Query SQLs"]`
            );
        }
    }

    return {
        errors,
        queryCount,
        pgVariantCount,
        pgFilesOnDisk: pgFilesOnDisk.length,
    };
}

function makeTempFixture(files) {
    const dir = mkdtempSync(join(tmpdir(), 'mj-pg-query-parity-'));
    for (const [relPath, content] of Object.entries(files)) {
        const fullPath = join(dir, relPath);
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, content, 'utf8');
    }
    return dir;
}

function validQueryJson({ name = 'Sample Query', sqlRef = '@file:SQL/sample.sql', pgRef = '@file:SQL/sample.pg.sql', includePg = true } = {}) {
    const record = {
        fields: {
            Name: name,
            SQL: sqlRef,
        },
        relatedEntities: includePg
            ? {
                  'MJ: Query SQLs': [
                      {
                          fields: {
                              QueryID: '@parent:ID',
                              SQLDialectID: '@lookup:MJ: SQL Dialects.PlatformKey=postgresql',
                              SQL: pgRef,
                          },
                          primaryKey: {
                              ID: '11111111-2222-4333-8444-555555555555',
                          },
                      },
                  ],
              }
            : {},
        primaryKey: {
            ID: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
        },
    };
    return JSON.stringify([record], null, 2);
}

/**
 * Runs unit tests against temporary fixtures to prove every failure mode is caught
 * and valid fixtures pass without false positives.
 */
export function runSelfTest() {
    const tests = [
        {
            name: 'valid fixture passes (including T-SQL mentions inside comments, strings, dollar-quotes, Nunjucks, and PG ARRAY[])',
            fn() {
                const dir = makeTempFixture({
                    '.mj-sync.json': JSON.stringify({ entity: 'MJ: Queries' }),
                    '.sample.json': validQueryJson({
                        name: 'Sample Query',
                        sqlRef: '@file:SQL/sub/sample.sql',
                        pgRef: '@file:SQL/sub/sample.pg.sql',
                    }),
                    'SQL/sub/sample.sql': 'SELECT TOP 10 ISNULL(t.ID, 0) FROM [__mj].[vwTags] t',
                    'SQL/sub/sample.pg.sql': [
                        '-- Mirrors sample.sql: [__mj].[vwTags] -> __mj."vwTags", ISNULL() -> COALESCE(), GETUTCDATE() -> NOW()',
                        '/* Block comment with SELECT TOP 5, DATEADD(day, 1, x), TRY_CONVERT(INT, x), FOR JSON PATH */',
                        'SELECT',
                        '    COALESCE(t."Name", \'ISNULL([__mj]) SELECT TOP 1 GETUTCDATE()\') AS "Name",',
                        '    ARRAY[t."ID"] AS "TagIds",',
                        '    $$DATEADD(day, 1, GETUTCDATE()) FOR JSON PATH$$ AS "DocNote"',
                        'FROM __mj."vwTags" t',
                        'WHERE t."DisplayName" = {{ tagName | sqlString }}',
                        'LIMIT 10',
                    ].join('\n'),
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.deepEqual(result.errors, [], `Expected 0 errors, got: ${result.errors.join('; ')}`);
                    assert.equal(result.queryCount, 1);
                    assert.equal(result.pgVariantCount, 1);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
        {
            name: 'fails when query JSON is missing MJ: Query SQLs postgresql entry',
            fn() {
                const dir = makeTempFixture({
                    '.missing-entry.json': validQueryJson({ name: 'Missing Entry', includePg: false }),
                    'SQL/sample.sql': 'SELECT 1',
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.equal(result.errors.length, 1);
                    assert.match(result.errors[0], /missing PostgreSQL entry/i);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
        {
            name: 'fails when referenced .pg.sql file is missing on disk',
            fn() {
                const dir = makeTempFixture({
                    '.missing-file.json': validQueryJson({ name: 'Missing File' }),
                    'SQL/sample.sql': 'SELECT 1',
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.equal(result.errors.length, 1);
                    assert.match(result.errors[0], /does not exist/i);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
        {
            name: 'fails when an orphaned .pg.sql file exists on disk',
            fn() {
                const dir = makeTempFixture({
                    '.sample.json': validQueryJson({ name: 'Sample' }),
                    'SQL/sample.sql': 'SELECT 1',
                    'SQL/sample.pg.sql': 'SELECT 1',
                    'SQL/nested/orphan.pg.sql': 'SELECT 2',
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.equal(result.errors.length, 1);
                    assert.match(result.errors[0], /orphaned \.pg\.sql/i);
                    assert.match(result.errors[0], /SQL\/nested\/orphan\.pg\.sql/);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
        {
            name: 'fails when .pg.sql file is empty or comments-only',
            fn() {
                const dir = makeTempFixture({
                    '.sample.json': validQueryJson({ name: 'Empty PG' }),
                    'SQL/sample.sql': 'SELECT 1',
                    'SQL/sample.pg.sql': '-- TODO: port later\n/* empty */\n',
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.equal(result.errors.length, 1);
                    assert.match(result.errors[0], /no executable statements/i);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
        {
            name: 'fails on T-SQLisms in .pg.sql (bracketed identifiers, SELECT TOP, T-SQL functions, FOR JSON PATH, table hints, APPLY)',
            fn() {
                const cases = [
                    { sql: 'SELECT * FROM [__mj].[vwTags]', expectMatch: /bracketed identifier/i },
                    { sql: 'SELECT TOP 5 "ID" FROM __mj."vwTags"', expectMatch: /SELECT TOP/i },
                    { sql: 'SELECT ISNULL("Weight", 0) FROM __mj."vwTaggedItems"', expectMatch: /ISNULL\(\)/i },
                    { sql: 'SELECT GETUTCDATE() AS "Now"', expectMatch: /GETUTCDATE\(\)/i },
                    { sql: 'SELECT DATEADD(day, -7, NOW()) AS "Cutoff"', expectMatch: /DATEADD\(\)/i },
                    { sql: 'SELECT TRY_CONVERT(INT, "Weight") FROM __mj."vwTaggedItems"', expectMatch: /TRY_CONVERT\(\)/i },
                    { sql: 'SELECT "ID" FROM __mj."vwTags" FOR JSON PATH', expectMatch: /FOR JSON PATH/i },
                    { sql: 'SELECT "ID" FROM __mj."vwTags" WITH (NOLOCK)', expectMatch: /table hint/i },
                    { sql: 'SELECT LEN("Name") FROM __mj."vwTags"', expectMatch: /LEN\(\)/i },
                    { sql: 'SELECT NEWID() AS "ID"', expectMatch: /NEWID\(\)/i },
                    { sql: 'SELECT CHARINDEX(\'a\', "Name") FROM __mj."vwTags"', expectMatch: /CHARINDEX\(\)/i },
                    { sql: 'SELECT t."ID" FROM __mj."vwTags" t OUTER APPLY (SELECT 1 AS "X") x', expectMatch: /APPLY/i },
                    { sql: 'SELECT t."ID" FROM __mj."vwTags" t CROSS APPLY (SELECT 1 AS "X") x', expectMatch: /APPLY/i },
                    { sql: 'SELECT t.[Name] FROM __mj."vwTags" t', expectMatch: /bracketed identifier/i },
                ];

                for (const tc of cases) {
                    const dir = makeTempFixture({
                        '.sample.json': validQueryJson({ name: 'Bad PG SQL' }),
                        'SQL/sample.sql': 'SELECT 1',
                        'SQL/sample.pg.sql': tc.sql,
                    });
                    try {
                        const result = checkQueriesDirectory(dir);
                        assert.ok(result.errors.length >= 1, `Expected failure for SQL: ${tc.sql}`);
                        assert.match(result.errors.join('\n'), tc.expectMatch, `Mismatch for SQL: ${tc.sql}`);
                    } finally {
                        rmSync(dir, { recursive: true, force: true });
                    }
                }
            },
        },
        {
            name: 'PostgreSQL array subscripts are not reported as bracketed identifiers',
            fn() {
                const dir = makeTempFixture({
                    '.sample.json': validQueryJson({ name: 'Array Subscripts' }),
                    'SQL/sample.sql': 'SELECT 1',
                    'SQL/sample.pg.sql': [
                        'SELECT',
                        '    (regexp_split_to_array(t."Name", \' \'))[n] AS "Word",',
                        '    parts.arr[n] AS "Part",',
                        '    t."Path"[n] AS "Segment",',
                        '    grid.cells[n][n] AS "Cell"',
                        'FROM __mj."vwTags" t',
                    ].join('\n'),
                });
                try {
                    const result = checkQueriesDirectory(dir);
                    assert.deepEqual(result.errors, [], `Expected 0 errors, got: ${result.errors.join('; ')}`);
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
            },
        },
    ];

    let passed = 0;
    for (const test of tests) {
        try {
            test.fn();
            console.log(`PASS: ${test.name}`);
            passed++;
        } catch (err) {
            console.error(`FAIL: ${test.name}`);
            console.error(`  ${err.stack || err.message}`);
            return false;
        }
    }
    console.log(`Self-test passed (${passed}/${tests.length}).`);
    return true;
}

function main() {
    const args = process.argv.slice(2);
    if (args.includes('--help') || args.includes('-h')) {
        console.log('Usage: node scripts/check-pg-query-parity.mjs [--self-test] [queriesDir]');
        process.exit(0);
    }

    if (args.includes('--self-test')) {
        process.exit(runSelfTest() ? 0 : 1);
    }

    const positional = args.filter((a) => !a.startsWith('-'));
    if (positional.length > 1) {
        console.error('Usage error: expected at most one queriesDir argument.');
        process.exit(2);
    }

    const targetDir = positional[0] ? resolve(positional[0]) : DEFAULT_QUERIES_DIR;
    const result = checkQueriesDirectory(targetDir);

    if (result.errors.length > 0) {
        console.error(`PostgreSQL query parity check FAILED (${result.errors.length} issue(s) across ${result.queryCount} queries):`);
        for (const err of result.errors) {
            console.error(`  - ${err}`);
        }
        process.exit(1);
    }

    console.log(
        `PostgreSQL query parity check PASSED: ${result.queryCount} queries verified, ${result.pgVariantCount} PG variants, ${result.pgFilesOnDisk} .pg.sql files, 0 issues.`
    );
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isDirectRun) {
    main();
}
