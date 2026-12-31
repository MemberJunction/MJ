#!/usr/bin/env node
/**
 * Appends a published release to release-lines.json's MECHANICAL fields.
 *
 * STREAMING & LARGE-FILE SAFETY
 * -----------------------------
 * Metadata-sync migrations routinely exceed 8 MiB (150k+ lines), and `release-lines.json`
 * grows over time. This script streams SQL migrations directly from `git show` through a
 * bounded-memory lexical DDL scanner (zero ENOBUFS cap) and writes `release-lines.json`
 * atomically via temp file + rename.
 *
 * DYNAMIC SQL SAFETY
 * ------------------
 * Single-quoted string literals are normally skipped so metadata INSERT text containing
 * English words like "create" or "drop" does not false-positive. However, if a migration
 * invokes `EXEC` / `EXECUTE` / `sp_executesql`, DDL keywords inside subsequent string
 * literals ARE scanned so dynamic DDL (`EXEC('ALTER TABLE ...')`) is still caught as `schema`.
 */

import { readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

export const DB_IMPACTS = ['none', 'metadata', 'repair', 'schema'];
export const MAX_MIGRATION_FILES = 2000;
export const MAX_MIGRATION_BYTES = 64 * 1024 * 1024;

const STREAM_SCAN_CHUNK_CHARS = 65536;
const RX_EDGE = /^(\d+)\.(\d+)\.(\d+)-edge\.(\d+)$/;
const RX_LINE = /^(\d+)\.(\d+)\.(\d+)$/;
const DDL_KEYWORDS = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME']);

export function classifyChannel(version) {
    if (typeof version !== 'string' || version.length === 0) throw new Error('version is required');
    if (RX_EDGE.test(version)) return { kind: 'edge' };
    const line = RX_LINE.exec(version);
    if (line) return { kind: 'line', lineKey: `${line[1]}.${line[2]}` };
    throw new Error(`version "${version}" is neither X.Y.Z nor X.Y.Z-edge.N`);
}

export function parseReleaseVersion(version) {
    const edgeMatch = RX_EDGE.exec(version);
    if (edgeMatch) {
        return {
            major: Number(edgeMatch[1]),
            minor: Number(edgeMatch[2]),
            patch: Number(edgeMatch[3]),
            edge: Number(edgeMatch[4]),
        };
    }
    const lineMatch = RX_LINE.exec(version);
    if (lineMatch) {
        return {
            major: Number(lineMatch[1]),
            minor: Number(lineMatch[2]),
            patch: Number(lineMatch[3]),
            edge: null,
        };
    }
    throw new Error(`version "${version}" is neither X.Y.Z nor X.Y.Z-edge.N`);
}

export function compareReleaseVersions(a, b) {
    const va = parseReleaseVersion(a);
    const vb = parseReleaseVersion(b);
    for (const key of ['major', 'minor', 'patch']) {
        if (va[key] !== vb[key]) return va[key] < vb[key] ? -1 : 1;
    }
    if (va.edge === vb.edge) return 0;
    if (va.edge === null) return 1;
    if (vb.edge === null) return -1;
    return va.edge < vb.edge ? -1 : 1;
}

export function stripSqlComments(sql) {
    return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function isWordChar(code) {
    return (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95
    );
}

/**
 * Stateful, O(1)-memory lexical SQL scanner for DDL keywords.
 *
 * Skips line comments (`--`), block comments (`/* ... *\/`), and ordinary single-quoted data
 * strings — while still scanning single-quoted strings whenever dynamic SQL (`EXEC`, `EXECUTE`,
 * `sp_executesql`) appears in the statement/batch so `EXEC('ALTER TABLE ...')` is classified
 * conservatively as `schema`.
 */
export function createSqlDdlScanner() {
    let state = 'code'; // 'code' | 'line_comment' | 'block_comment' | 'single_quote'
    let pendingChar = '';
    let wordBuf = '';
    let strWordBuf = '';
    let firstHit = null;
    let sawDynamicSql = false;
    let firstStringDdlHit = null;
    // Track whether we just saw EXEC/EXECUTE so ordinary stored procedure calls
    // (`EXEC spSaveMetadata 'CREATE ...'`) do NOT trigger dynamic-SQL string scanning, while
    // `EXEC(`, `EXECUTE '...'`, `EXECUTE N'...'`, `EXECUTE @var`, `EXECUTE format(`, and
    // `sp_executesql` DO trigger dynamic-SQL string scanning.
    let execExpecting = 'none'; // 'none' | 'next' | 'after_n' | 'after_format'

    function markDynamicSql() {
        sawDynamicSql = true;
        execExpecting = 'none';
        if (firstStringDdlHit !== null && firstHit === null) {
            firstHit = firstStringDdlHit;
        }
    }

    function flushWord() {
        if (wordBuf.length > 0) {
            const upper = wordBuf.toUpperCase();
            if (DDL_KEYWORDS.has(upper) && firstHit === null) {
                firstHit = upper;
            }
            if (upper === 'SP_EXECUTESQL') {
                markDynamicSql();
            } else if (upper === 'EXEC' || upper === 'EXECUTE') {
                execExpecting = 'next';
            } else if (execExpecting === 'next') {
                if (upper === 'N') {
                    execExpecting = 'after_n';
                } else if (upper === 'FORMAT') {
                    execExpecting = 'after_format';
                } else {
                    // Ordinary stored procedure identifier (e.g. EXEC spCreateRecord ...)
                    execExpecting = 'none';
                }
            } else if (execExpecting !== 'none') {
                execExpecting = 'none';
            }
            wordBuf = '';
        }
    }

    function flushStrWord() {
        if (strWordBuf.length > 0) {
            const upper = strWordBuf.toUpperCase();
            if (DDL_KEYWORDS.has(upper)) {
                if (firstStringDdlHit === null) firstStringDdlHit = upper;
                if (sawDynamicSql && firstHit === null) firstHit = upper;
            }
            strWordBuf = '';
        }
    }

    function feed(chunk) {
        if (firstHit !== null) return firstHit;
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            const code = text.charCodeAt(i);

            if (state === 'line_comment') {
                if (ch === '\n') state = 'code';
                continue;
            }

            if (state === 'block_comment') {
                if (pendingChar === '*') {
                    if (ch === '/') {
                        state = 'code';
                        pendingChar = '';
                    } else if (ch !== '*') {
                        pendingChar = '';
                    }
                } else if (ch === '*') {
                    pendingChar = '*';
                }
                continue;
            }

            if (state === 'single_quote') {
                if (pendingChar === "'") {
                    if (ch === "'") {
                        flushStrWord();
                        if (firstHit !== null) return firstHit;
                        pendingChar = '';
                        continue;
                    }
                    flushStrWord();
                    if (firstHit !== null) return firstHit;
                    state = 'code';
                    pendingChar = '';
                } else {
                    if (ch === "'") {
                        flushStrWord();
                        if (firstHit !== null) return firstHit;
                        pendingChar = "'";
                    } else if (isWordChar(code)) {
                        strWordBuf = strWordBuf.length < 32 ? strWordBuf + ch : '__LONG__';
                    } else {
                        flushStrWord();
                        if (firstHit !== null) return firstHit;
                    }
                    continue;
                }
            }

            // state === 'code'
            if (pendingChar === '-') {
                if (ch === '-') {
                    flushWord();
                    if (firstHit !== null) return firstHit;
                    state = 'line_comment';
                    pendingChar = '';
                    continue;
                }
                pendingChar = '';
            } else if (pendingChar === '/') {
                if (ch === '*') {
                    flushWord();
                    if (firstHit !== null) return firstHit;
                    state = 'block_comment';
                    pendingChar = '';
                    continue;
                }
                pendingChar = '';
            }

            if (isWordChar(code)) {
                if (execExpecting === 'after_n' || execExpecting === 'after_format') {
                    execExpecting = 'none';
                }
                wordBuf = wordBuf.length < 32 ? wordBuf + ch : '__LONG__';
            } else {
                flushWord();
                if (firstHit !== null) return firstHit;
                if (ch === '-') {
                    pendingChar = '-';
                    execExpecting = 'none';
                } else if (ch === '/') {
                    pendingChar = '/';
                    execExpecting = 'none';
                } else if (ch === "'") {
                    if (execExpecting === 'next' || execExpecting === 'after_n') {
                        markDynamicSql();
                        if (firstHit !== null) return firstHit;
                    } else {
                        execExpecting = 'none';
                    }
                    state = 'single_quote';
                    strWordBuf = '';
                } else if (ch === '(') {
                    if (execExpecting === 'next' || execExpecting === 'after_format') {
                        markDynamicSql();
                        if (firstHit !== null) return firstHit;
                    } else {
                        execExpecting = 'none';
                    }
                } else if (ch === '@') {
                    if (execExpecting === 'next') {
                        markDynamicSql();
                        if (firstHit !== null) return firstHit;
                    } else {
                        execExpecting = 'none';
                    }
                } else if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
                    execExpecting = 'none';
                }
            }
        }
        return firstHit;
    }

    function end() {
        if (state === 'code') flushWord();
        if (state === 'single_quote') flushStrWord();
        if (sawDynamicSql && firstStringDdlHit !== null && firstHit === null) {
            firstHit = firstStringDdlHit;
        }
        return firstHit;
    }

    return { feed, end };
}

export function scanSqlStringForDdl(sql) {
    const scanner = createSqlDdlScanner();
    for (let offset = 0; offset < sql.length; offset += STREAM_SCAN_CHUNK_CHARS) {
        const hit = scanner.feed(sql.slice(offset, offset + STREAM_SCAN_CHUNK_CHARS));
        if (hit !== null) return hit;
    }
    return scanner.end();
}

export async function scanSqlStreamForDdl(readable) {
    const scanner = createSqlDdlScanner();
    const decoder = new StringDecoder('utf8');
    for await (const chunk of readable) {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        if (text.length === 0) continue;
        const hit = scanner.feed(text);
        if (hit !== null) {
            if (typeof readable.destroy === 'function') {
                readable.destroy();
            }
            return hit;
        }
    }
    const tail = decoder.end();
    if (tail.length > 0) {
        const hit = scanner.feed(tail);
        if (hit !== null) return hit;
    }
    return scanner.end();
}

export function classifyDbImpact(files, readFile) {
    if (files.length === 0) return { dbImpact: 'none', evidence: [] };
    if (files.length > MAX_MIGRATION_FILES) {
        throw new Error(`${files.length} migration files in range, over the ${MAX_MIGRATION_FILES} cap — classify by hand with --db-impact`);
    }
    const evidence = [];
    for (const f of files) {
        const sql = readFile(f);
        const hit = scanSqlStringForDdl(sql);
        if (hit) evidence.push(`${f}: ${hit}`);
    }
    if (evidence.length > 0) return { dbImpact: 'schema', evidence };
    return { dbImpact: 'metadata', evidence: files.map((f) => `${f}: no DDL keyword`) };
}

export async function classifyDbImpactStream(files, openOrScan) {
    if (files.length === 0) return { dbImpact: 'none', evidence: [] };
    if (files.length > MAX_MIGRATION_FILES) {
        throw new Error(`${files.length} migration files in range, over the ${MAX_MIGRATION_FILES} cap — classify by hand with --db-impact`);
    }
    const evidence = [];
    for (const f of files) {
        const source = await openOrScan(f);
        const hit =
            source !== null && typeof source === 'object' && Symbol.asyncIterator in source
                ? await scanSqlStreamForDdl(source)
                : source;
        if (hit) evidence.push(`${f}: ${hit}`);
    }
    if (evidence.length > 0) return { dbImpact: 'schema', evidence };
    return { dbImpact: 'metadata', evidence: files.map((f) => `${f}: no DDL keyword`) };
}

export function appendRelease(doc, version, dbImpact) {
    if (!DB_IMPACTS.includes(dbImpact)) throw new Error(`dbImpact "${dbImpact}" not one of ${DB_IMPACTS.join('|')}`);
    const next = structuredClone(doc);
    const channel = classifyChannel(version);

    const target = channel.kind === 'edge' ? next.edge : next.lines?.[channel.lineKey];
    if (!target) {
        throw new Error(
            `line ${channel.lineKey} is not in release-lines.json. A line release for an unknown ` +
            `line means the line branch was cut without its entry — add the entry in a reviewed PR first.`,
        );
    }
    if (!target.newest || compareReleaseVersions(version, target.newest) >= 0) {
        target.newest = version;
    }
    target.releases = { ...(target.releases ?? {}), [version]: { dbImpact } };
    return next;
}

export function assertOnlyMechanicalChange(before, after) {
    const strip = (doc) => {
        const c = structuredClone(doc);
        for (const holder of [c.edge, ...Object.values(c.lines ?? {})]) {
            if (!holder) continue;
            delete holder.newest;
            delete holder.releases;
        }
        return JSON.stringify(c);
    };
    if (strip(before) !== strip(after)) {
        throw new Error('refusing to write: a non-mechanical field changed (status/certifiedBuild/dates are §8 territory)');
    }
}

export function reconcileDbImpact(explicit, classified) {
    if (explicit === 'none' && classified !== 'none') {
        throw new Error(
            `--db-impact none contradicts the release contents (classified "${classified}"): ` +
            `migrations shipped in this range. Record the real impact, or fix the range.`,
        );
    }
    return explicit;
}

export function parseCliArgs(argv) {
    const args = { version: null, dbImpact: null, file: 'release-lines.json', since: null, until: 'HEAD', dryRun: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--version') args.version = argv[++i];
        else if (a === '--db-impact') args.dbImpact = argv[++i];
        else if (a === '--file') args.file = argv[++i];
        else if (a === '--since') args.since = argv[++i];
        else if (a === '--until') args.until = argv[++i];
        else if (a === '--dry-run') args.dryRun = true;
        else throw new Error(`unknown argument "${a}"`);
    }
    if (!args.version) throw new Error('--version is required');
    return args;
}

export function writeReleaseLinesAtomic(filePath, doc) {
    const dir = dirname(filePath);
    const tmpPath = join(dir, `.release-lines.${process.pid}.${Date.now()}.tmp`);
    try {
        const serialized = `${JSON.stringify(doc, null, 2)}\n`;
        writeFileSync(tmpPath, serialized, 'utf8');
        renameSync(tmpPath, filePath);
    } catch (err) {
        try { unlinkSync(tmpPath); } catch { /* ignore cleanup errors */ }
        throw err;
    }
}

function changedMigrationFiles(since, until) {
    const out = execFileSync('git', ['diff', '--name-only', `${since}..${until}`, '--', 'migrations/'], {
        encoding: 'utf8',
        maxBuffer: MAX_MIGRATION_BYTES,
    });
    return out.split('\n').map((s) => s.trim()).filter((s) => s.endsWith('.sql'));
}

export function readMigrationAtRef(ref, path, exec = execFileSync) {
    try {
        return exec('git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: MAX_MIGRATION_BYTES });
    } catch (e) {
        if (e && e.code === 'ENOBUFS') {
            throw new Error(`${path} at ${ref} exceeds the ${MAX_MIGRATION_BYTES}-byte read cap — classify by hand with --db-impact`);
        }
        throw e;
    }
}

export function scanMigrationAtRefStream(ref, filePath, spawnFn = spawn) {
    return new Promise((resolve, reject) => {
        const child = spawnFn('git', ['show', `${ref}:${filePath}`], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const scanner = createSqlDdlScanner();
        let stderr = '';
        let settled = false;
        let hitEarly = null;

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');

        child.stdout.on('data', (chunk) => {
            if (hitEarly !== null) return;
            const hit = scanner.feed(chunk);
            if (hit !== null) {
                hitEarly = hit;
                child.kill('SIGTERM');
            }
        });

        child.stderr.on('data', (chunk) => {
            if (stderr.length < 4096) stderr += chunk;
        });

        child.on('error', (err) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        });

        child.on('close', (code, signal) => {
            if (settled) return;
            settled = true;
            if (hitEarly !== null) {
                resolve(hitEarly);
                return;
            }
            if (code !== 0) {
                const detail = stderr.trim() || `exit code ${code ?? signal}`;
                reject(new Error(`git show ${ref}:${filePath} failed: ${detail}`));
                return;
            }
            resolve(scanner.end());
        });
    });
}

async function main(argv) {
    const args = parseCliArgs(argv);
    const before = JSON.parse(readFileSync(args.file, 'utf8'));

    let dbImpact = args.dbImpact;
    if (dbImpact !== null && args.since !== null) {
        const files = changedMigrationFiles(args.since, args.until);
        const verdict = await classifyDbImpactStream(files, (f) => scanMigrationAtRefStream(args.until, f));
        reconcileDbImpact(dbImpact, verdict.dbImpact);
        if (dbImpact !== verdict.dbImpact) {
            console.log(`using stated dbImpact=${dbImpact} over classified ${verdict.dbImpact} (${files.length} migration file(s))`);
        }
    }
    if (dbImpact === null) {
        if (!args.since) throw new Error('pass --db-impact, or --since <ref> so the impact can be classified');
        const files = changedMigrationFiles(args.since, args.until);
        const verdict = await classifyDbImpactStream(files, (f) => scanMigrationAtRefStream(args.until, f));
        dbImpact = verdict.dbImpact;
        console.log(`classified dbImpact=${dbImpact} from ${files.length} migration file(s) in ${args.since}..${args.until}`);
        for (const e of verdict.evidence) console.log(`  ${e}`);
        if (dbImpact === 'schema') {
            console.log('NOTE: a generated-object repair (§12) also matches this tripwire. If that is what');
            console.log('      this release is, correct the entry to "repair" in a follow-up PR.');
        }
    }

    const after = appendRelease(before, args.version, dbImpact);
    assertOnlyMechanicalChange(before, after);

    if (args.dryRun) {
        console.log(`[dry-run] would record ${args.version} (dbImpact=${dbImpact}) in ${args.file}`);
        return;
    }
    writeReleaseLinesAtomic(args.file, after);
    console.log(`recorded ${args.version} (dbImpact=${dbImpact}) in ${args.file}`);
}

// process.argv[1] is undefined when this module is imported without a script path
// (`node -e`, a test runner harness); pathToFileURL throws on undefined, so check first.
function isDirectEntrypoint(metaUrl) {
    if (!process.argv[1]) return false;
    try {
        return metaUrl === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return metaUrl === pathToFileURL(resolve(process.argv[1])).href;
    }
}

const isEntrypoint = isDirectEntrypoint(import.meta.url);
if (isEntrypoint) {
    main(process.argv.slice(2)).catch((e) => {
        console.error(`::error::append-release-line: ${e.message}`);
        process.exit(1);
    });
}
