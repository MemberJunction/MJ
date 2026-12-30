#!/usr/bin/env node
/**
 * MemberJunction Automated Full-Stack Release Certification Runner (AI Build Engineer).
 *
 * Orchestrates non-compensatory release clearance across:
 *   1. Fresh isolated SQL Server + PostgreSQL bootstrap & dual-DB parity verification
 *   2. Layer 1: Unit tests, source guards, zero-orphan check guard, perf/scale guards
 *   3. Layer 2: Dual-DB deterministic SQL Server + PostgreSQL integration suites + all 31 *.check.mjs tiers (world + db + live-api)
 *   4. 7-Layer BizApps OpenApp DAG walk (MJ -> bizapps-common -> ... -> more-cheese)
 *   5. Layer 3: Async Armed Playwright E2E against live isolated MJAPI + MJExplorer (strict port ownership & full process-group teardown)
 *   6. Machine-readable JSON + Markdown Release Clearance Scorecard (`PASS` | `DIAGNOSTIC_PASS` | `HOLD`)
 */

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { LoadDagManifest, ResolveExecutionPlan, InspectRepoMigrationParity } from './dag.mjs';
import {
    AssertIsolatedDatabaseName,
    EvaluateReleaseScorecard,
    RenderScorecardMarkdown,
} from './scorecard.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'artifacts', 'release-certification');
const REQUIRED_E2E_SPECS = ['omnibar.spec.ts', 'chat-drafts.spec.ts', 'flagship-inbox-and-skills.spec.ts'];
const ALL_HARNESS_TIERS = ['world', 'db', 'live-api'];
const HEALTH_POLL_INTERVAL_MS = 1_500; // 1.5s poll cadence while waiting for isolated MJAPI / Explorer readiness
const HEALTH_MAX_ATTEMPTS = 120; // 180s upper bound for isolated server boot
const SHUTDOWN_WAIT_MS = 5_000; // Grace period before escalating child process-group kill to SIGKILL

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm',
};

/**
 * Strictly parse CLI arguments (Astra H-08 & H-09).
 * Supports both '--flag value' and '--flag=value', rejects unknown flags/positional args,
 * and NEVER falls back to ambient DB_DATABASE / PG_DATABASE environment variables.
 */
export function ParseCliArgs(argv, env = process.env) {
    const opts = {
        mode: 'full-report',
        profile: 'core',
        apps: [],
        workspaceRoot: null,
        cloneMissing: false,
        diagnostic: false,
        allowMissingDagRepos: false,
        allowDownstreamPgGap: false,
        skipBootstrap: false,
        skipE2e: false,
        skipSqlIt: false,
        skipPgIt: false,
        runMutationTests: false,
        harnessTiers: [...ALL_HARNESS_TIERS],
        customHarnessTiers: false,
        sqlDb: env.RELCERT_SQL_DB || 'MJ_RelCert_CI',
        pgDb: env.RELCERT_PG_DB || 'mj_rel_cert_pg',
        apiPort: Number(env.RELCERT_API_PORT || 4091),
        explorerPort: Number(env.RELCERT_EXPLORER_PORT || 4291),
        outDir: DEFAULT_OUT_DIR,
        jsonOut: null,
        mdOut: null,
        dryRun: false,
        itSample: null,
        e2eSpecs: [...REQUIRED_E2E_SPECS],
        customE2eSpecs: false,
    };

    const BOOLEAN_FLAGS = new Set([
        '--clone-missing',
        '--diagnostic',
        '--allow-missing-dag-repos',
        '--allow-downstream-pg-gap',
        '--skip-bootstrap',
        '--skip-e2e',
        '--skip-sql-it',
        '--skip-pg-it',
        '--mutation',
        '--dry-run',
    ]);

    const VALUE_FLAGS = new Set([
        '--mode',
        '--profile',
        '--apps',
        '--workspace-root',
        '--harness-tiers',
        '--sql-db',
        '--pg-db',
        '--api-port',
        '--explorer-port',
        '--out-dir',
        '--json-out',
        '--md-out',
        '--it-sample',
        '--e2e-specs',
    ]);

    for (let i = 2; i < argv.length; i++) {
        const rawArg = String(argv[i] ?? '');
        let flag = rawArg;
        let inlineValue = undefined;
        const eqIdx = rawArg.indexOf('=');
        if (eqIdx > 0 && rawArg.startsWith('--')) {
            flag = rawArg.slice(0, eqIdx);
            inlineValue = rawArg.slice(eqIdx + 1);
        }

        if (BOOLEAN_FLAGS.has(flag)) {
            if (inlineValue !== undefined) {
                throw new Error(`Boolean flag '${flag}' does not accept an inline value ('${rawArg}')`);
            }
            if (flag === '--clone-missing') opts.cloneMissing = true;
            else if (flag === '--diagnostic') opts.diagnostic = true;
            else if (flag === '--allow-missing-dag-repos') opts.allowMissingDagRepos = true;
            else if (flag === '--allow-downstream-pg-gap') opts.allowDownstreamPgGap = true;
            else if (flag === '--skip-bootstrap') opts.skipBootstrap = true;
            else if (flag === '--skip-e2e') opts.skipE2e = true;
            else if (flag === '--skip-sql-it') opts.skipSqlIt = true;
            else if (flag === '--skip-pg-it') opts.skipPgIt = true;
            else if (flag === '--mutation') opts.runMutationTests = true;
            else if (flag === '--dry-run') opts.dryRun = true;
            continue;
        }

        if (!VALUE_FLAGS.has(flag)) {
            throw new Error(`Unknown or unsupported CLI argument: '${rawArg}'`);
        }

        let val;
        if (inlineValue !== undefined) {
            val = inlineValue;
        } else {
            if (i + 1 >= argv.length) {
                throw new Error(`Missing required value for CLI flag '${flag}'`);
            }
            val = String(argv[++i]);
            if (val.startsWith('-')) {
                throw new Error(`Missing value for CLI flag '${flag}' (unexpected flag token '${val}')`);
            }
        }
        if (val.trim() === '') {
            throw new Error(`Empty value provided for CLI flag '${flag}'`);
        }

        if (flag === '--mode') opts.mode = val;
        else if (flag === '--profile') opts.profile = val;
        else if (flag === '--apps') opts.apps = val.split(',').map((s) => s.trim()).filter(Boolean);
        else if (flag === '--workspace-root') opts.workspaceRoot = path.resolve(val);
        else if (flag === '--harness-tiers') {
            opts.harnessTiers = val.split(',').map((s) => s.trim()).filter(Boolean);
            opts.customHarnessTiers = true;
        }
        else if (flag === '--sql-db') opts.sqlDb = val;
        else if (flag === '--pg-db') opts.pgDb = val;
        else if (flag === '--api-port') opts.apiPort = Number(val);
        else if (flag === '--explorer-port') opts.explorerPort = Number(val);
        else if (flag === '--out-dir') opts.outDir = path.resolve(val);
        else if (flag === '--json-out') opts.jsonOut = path.resolve(val);
        else if (flag === '--md-out') opts.mdOut = path.resolve(val);
        else if (flag === '--it-sample') opts.itSample = val.split(',').map((s) => s.trim()).filter(Boolean);
        else if (flag === '--e2e-specs') {
            opts.e2eSpecs = val.split(',').map((s) => s.trim()).filter(Boolean);
            opts.customE2eSpecs = true;
        }
    }

    if (opts.mode !== 'full-report' && opts.mode !== 'fail-fast') {
        throw new Error(`Invalid --mode '${opts.mode}'. Expected 'full-report' or 'fail-fast'.`);
    }
    if (!Number.isInteger(opts.apiPort) || opts.apiPort <= 0 || opts.apiPort > 65535) {
        throw new Error(`Invalid --api-port '${opts.apiPort}'. Expected integer 1..65535.`);
    }
    if (!Number.isInteger(opts.explorerPort) || opts.explorerPort <= 0 || opts.explorerPort > 65535) {
        throw new Error(`Invalid --explorer-port '${opts.explorerPort}'. Expected integer 1..65535.`);
    }
    return opts;
}

/** Detect whether CLI flags narrow execution to a diagnostic run rather than full release certification (R2-04). */
export function DetectDiagnosticReasons(opts, expectedProfileIds = []) {
    const reasons = [];
    if (opts.diagnostic) reasons.push('--diagnostic');
    if (opts.skipBootstrap) reasons.push('--skip-bootstrap');
    if (opts.skipSqlIt) reasons.push('--skip-sql-it');
    if (opts.skipPgIt) reasons.push('--skip-pg-it');
    if (opts.skipE2e) reasons.push('--skip-e2e');
    if (opts.itSample && opts.itSample.length > 0) reasons.push(`--it-sample (${opts.itSample.length} tests)`);
    if (opts.allowMissingDagRepos) reasons.push('--allow-missing-dag-repos');
    if (opts.allowDownstreamPgGap) reasons.push('--allow-downstream-pg-gap');
    if (opts.apps && opts.apps.length > 0) {
        const missingFromProfile = expectedProfileIds.filter((id) => !opts.apps.includes(id));
        if (expectedProfileIds.length === 0 || missingFromProfile.length > 0) {
            reasons.push(`custom --apps subset (${opts.apps.join(',')})`);
        }
    }
    if (opts.customHarnessTiers) {
        const missingTiers = ALL_HARNESS_TIERS.filter((t) => !opts.harnessTiers.includes(t));
        if (missingTiers.length > 0) {
            reasons.push(`subset --harness-tiers (missing: ${missingTiers.join(', ')})`);
        }
    }
    if (opts.customE2eSpecs) {
        const missing = REQUIRED_E2E_SPECS.filter((s) => !opts.e2eSpecs.includes(s));
        if (missing.length > 0) {
            reasons.push(`subset --e2e-specs (missing: ${missing.join(', ')})`);
        }
    }
    return reasons;
}

const AMBIENT_DB_ENV_PATTERN = /^(?:DB_|PG_|PGHOST$|PGPORT$|PGDATABASE$|PGUSER$|PGPASSWORD$|PGSSLMODE$|PGSERVICE$|CODEGEN_DB_|MSSQL_|DATABASE_URL$|POSTGRES_URL$|SQL_CONNECTION_STRING$)/i;

/**
 * Strip ambient database connection variables so no certification subprocess can ever
 * inherit unvalidated developer/staging/production database targets (Astra H-09).
 */
export function BuildSanitizedSubprocessEnv(baseEnv = process.env, overrides = {}) {
    const clean = {};
    for (const [k, v] of Object.entries(baseEnv || {})) {
        if (AMBIENT_DB_ENV_PATTERN.test(k)) continue;
        if (v !== undefined) clean[k] = v;
    }
    return { ...clean, ...overrides };
}

function runCmd(cmd, args, { cwd = REPO_ROOT, env = BuildSanitizedSubprocessEnv(process.env), timeoutMs = 1_800_000 } = {}) {
    const started = Date.now();
    const res = spawnSync(cmd, args, {
        cwd,
        env,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = typeof res.stdout === 'string' ? res.stdout : '';
    const stderr = typeof res.stderr === 'string' ? res.stderr : (res.error ? String(res.error.message || res.error) : '');
    const ok = !res.error && !res.signal && res.status === 0;
    return {
        ok,
        code: typeof res.status === 'number' ? res.status : 1,
        stdout,
        stderr: res.signal ? `${stderr}\nTerminated by signal ${res.signal}` : stderr,
        durationMs: Date.now() - started,
    };
}

/**
 * Non-blocking async command runner (R2-01): keeps the Node event loop free so in-process
 * static Explorer HTTP server and child-exit watchers remain live during Playwright & live-api execution.
 */
function runCmdAsync(cmd, args, { cwd = REPO_ROOT, env = BuildSanitizedSubprocessEnv(process.env), timeoutMs = 900_000, abortWatchers = [] } = {}) {
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        let settled = false;

        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearInterval(watcher);
            resolve({ ...result, durationMs: Date.now() - started });
        };

        child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish({ ok: false, code: 124, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms` });
        }, timeoutMs);

        const watcher = setInterval(() => {
            for (const w of abortWatchers) {
                if (w.state.exited) {
                    child.kill('SIGTERM');
                    finish({
                        ok: false,
                        code: 1,
                        stdout,
                        stderr: `${stderr}\nAborted: ${w.label} exited unexpectedly during execution (code=${w.state.code}, signal=${w.state.signal})`,
                    });
                    return;
                }
            }
        }, 500);

        child.once('error', (err) => {
            finish({ ok: false, code: 1, stdout, stderr: `${stderr}\n${err.message}` });
        });
        const checkAbortedWatcher = () => {
            for (const w of abortWatchers) {
                if (w.state.exited) {
                    return `Aborted: ${w.label} exited unexpectedly during execution (code=${w.state.code}, signal=${w.state.signal})`;
                }
            }
            return null;
        };

        const watcherCleanups = [];
        for (const w of abortWatchers) {
            if (w.proc && typeof w.proc.once === 'function') {
                const onWatchedExit = () => {
                    child.kill('SIGTERM');
                    finish({
                        ok: false,
                        code: 1,
                        stdout,
                        stderr: `${stderr}\nAborted: ${w.label} exited unexpectedly during execution (code=${w.state.code}, signal=${w.state.signal})`,
                    });
                };
                w.proc.once('exit', onWatchedExit);
                watcherCleanups.push(() => w.proc.off('exit', onWatchedExit));
            }
        }

        child.once('exit', (code, signal) => {
            for (const cleanup of watcherCleanups) cleanup();
            // H-01: Recheck every watched server before accepting command exit as success
            const watcherAbort = checkAbortedWatcher();
            if (watcherAbort) {
                finish({ ok: false, code: 1, stdout, stderr: `${stderr}\n${watcherAbort}` });
                return;
            }
            finish({
                ok: code === 0 && !signal,
                code: typeof code === 'number' ? code : 1,
                stdout,
                stderr: signal ? `${stderr}\nTerminated by signal ${signal}` : stderr,
            });
        });
    });
}

function captureCandidateProvenance() {
    const sha = runCmd('git', ['rev-parse', 'HEAD']).stdout.trim() || 'unknown';
    const branch = runCmd('git', ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() || 'unknown';
    return { repository: 'MemberJunction/MJ', sha, branch, nodeVersion: process.version, platform: process.platform };
}

function buildSqlEnv(opts) {
    const sqlUser = process.env.RELCERT_SQL_USER || 'sa';
    const sqlPass = process.env.RELCERT_SQL_PASSWORD || '';
    return BuildSanitizedSubprocessEnv(process.env, {
        DB_PLATFORM: 'sqlserver',
        DB_HOST: process.env.RELCERT_SQL_HOST || '127.0.0.1',
        DB_PORT: String(process.env.RELCERT_SQL_PORT || 1433),
        DB_DATABASE: opts.sqlDb,
        DB_USERNAME: sqlUser,
        DB_PASSWORD: sqlPass,
        CODEGEN_DB_USERNAME: sqlUser,
        CODEGEN_DB_PASSWORD: sqlPass,
        DB_TRUST_SERVER_CERTIFICATE: 'true',
    });
}

function buildPgEnv(opts) {
    const pgHost = process.env.RELCERT_PG_HOST || '127.0.0.1';
    const pgPort = String(process.env.RELCERT_PG_PORT || 5432);
    const pgUser = process.env.RELCERT_PG_USER || 'postgres';
    const pgPass = process.env.RELCERT_PG_PASSWORD || '';
    return BuildSanitizedSubprocessEnv(process.env, {
        DB_PLATFORM: 'postgresql',
        DB_HOST: pgHost,
        DB_PORT: pgPort,
        DB_DATABASE: opts.pgDb,
        DB_USERNAME: pgUser,
        DB_PASSWORD: pgPass,
        PG_HOST: pgHost,
        PG_PORT: pgPort,
        PG_DATABASE: opts.pgDb,
        PG_USERNAME: pgUser,
        PG_PASSWORD: pgPass,
        CODEGEN_DB_USERNAME: pgUser,
        CODEGEN_DB_PASSWORD: pgPass,
    });
}

function runDualDbBootstrapAndParity(opts) {
    const started = Date.now();
    const sqlEnv = buildSqlEnv(opts);
    const pgEnv = buildPgEnv(opts);

    if (!opts.skipBootstrap) {
        for (const [label, env] of [['SQL Server', sqlEnv], ['PostgreSQL', pgEnv]]) {
            for (const cliArgs of [
                ['packages/MJCLI/bin/run.js', 'migrate'],
                ['packages/MJCLI/bin/run.js', 'sync', 'push', '--dir=metadata', '--ci'],
                ['packages/MJCLI/bin/run.js', 'sync', 'push', '--dir=metadata-optional/integration-test', '--ci'],
            ]) {
                const res = runCmd(process.execPath, cliArgs, { env });
                if (!res.ok) {
                    return {
                        layer: {
                            status: 'failed',
                            executed: 1,
                            passed: 0,
                            failed: 1,
                            skipped: 0,
                            durationMs: Date.now() - started,
                            reason: `${label} ${cliArgs.slice(1).join(' ')} failed: ${(res.stderr || res.stdout).trim().slice(0, 300)}`,
                        },
                        dbParity: null,
                    };
                }
            }
        }
    }

    const parityProbe = runDualDbParityProbe(sqlEnv, pgEnv);
    return {
        layer: {
            status: parityProbe.ok ? 'passed' : 'failed',
            executed: 2,
            passed: parityProbe.ok ? 2 : 0,
            failed: parityProbe.ok ? 0 : 2,
            skipped: 0,
            durationMs: Date.now() - started,
            summary: parityProbe.summary,
            reason: parityProbe.error || undefined,
        },
        dbParity: parityProbe.metrics,
    };
}

function runDualDbParityProbe(sqlEnv, pgEnv) {
    const sqlPkgPath = path.join(REPO_ROOT, 'packages/SQLServerDataProvider/package.json');
    const pgPkgPath = path.join(REPO_ROOT, 'packages/PostgreSQLDataProvider/package.json');
    const script = `
        import { createRequire } from 'node:module';
        const sql = createRequire(${JSON.stringify(sqlPkgPath)})('mssql');
        const pg = createRequire(${JSON.stringify(pgPkgPath)})('pg');

        const sqlPool = await sql.connect({
            server: process.env.SQL_HOST,
            port: Number(process.env.SQL_PORT),
            database: process.env.SQL_DB,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASS,
            options: { trustServerCertificate: true, encrypt: false },
        });
        const sqlEnt = Number((await sqlPool.request().query('SELECT COUNT(*) AS cnt FROM [__mj].[Entity]')).recordset[0].cnt);
        const sqlTbl = Number((await sqlPool.request().query("SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='__mj' AND TABLE_TYPE='BASE TABLE'")).recordset[0].cnt);
        await sqlPool.close();

        const pgPool = new pg.Pool({
            host: process.env.PG_HOST,
            port: Number(process.env.PG_PORT),
            database: process.env.PG_DB,
            user: process.env.PG_USER,
            password: process.env.PG_PASS,
        });
        const pgEnt = Number((await pgPool.query('SELECT COUNT(*)::int AS cnt FROM "__mj"."Entity"')).rows[0].cnt);
        const pgTbl = Number((await pgPool.query("SELECT COUNT(*)::int AS cnt FROM information_schema.tables WHERE table_schema='__mj' AND table_type='BASE TABLE'")).rows[0].cnt);
        const pgRls = Number((await pgPool.query("SELECT COUNT(*)::int AS cnt FROM pg_policies WHERE schemaname='__mj'")).rows[0].cnt);
        await pgPool.end();

        console.log(JSON.stringify({ sqlEntityCount: sqlEnt, pgEntityCount: pgEnt, entityCountDelta: sqlEnt - pgEnt, sqlTableCount: sqlTbl, pgTableCount: pgTbl, pgRlsPolicyCount: pgRls }));
    `;
    const res = runCmd(process.execPath, ['--input-type=module', '-e', script], {
        env: BuildSanitizedSubprocessEnv(process.env, {
            SQL_HOST: sqlEnv.DB_HOST,
            SQL_PORT: sqlEnv.DB_PORT,
            SQL_DB: sqlEnv.DB_DATABASE,
            SQL_USER: sqlEnv.DB_USERNAME,
            SQL_PASS: sqlEnv.DB_PASSWORD,
            PG_HOST: pgEnv.PG_HOST,
            PG_PORT: pgEnv.PG_PORT,
            PG_DB: pgEnv.PG_DATABASE,
            PG_USER: pgEnv.PG_USERNAME,
            PG_PASS: pgEnv.PG_PASSWORD,
        }),
    });
    if (!res.ok) {
        return {
            ok: false,
            error: `Dual-DB parity probe failed: ${(res.stderr || res.stdout).trim().slice(0, 300)}`,
            summary: 'Dual-DB parity probe failed',
            metrics: null,
        };
    }
    const line = res.stdout.trim().split('\n').pop();
    const metrics = JSON.parse(line);
    const ok = metrics.entityCountDelta === 0 && metrics.sqlEntityCount > 0;
    return {
        ok,
        error: ok ? null : `Entity parity mismatch: SQL=${metrics.sqlEntityCount} vs PG=${metrics.pgEntityCount}`,
        summary: `SQL=${metrics.sqlEntityCount} entities / PG=${metrics.pgEntityCount} entities (PG RLS policies=${metrics.pgRlsPolicyCount})`,
        metrics,
    };
}

function runLayer1UnitAndGuards() {
    const started = Date.now();
    const steps = [
        { name: 'check-unwired-integration-checks', cmd: process.execPath, args: ['.github/scripts/check-unwired-integration-checks.mjs'] },
        { name: 'check-regression-suite', cmd: process.execPath, args: ['.github/scripts/check-regression-suite.mjs'] },
        { name: 'test-scripts', cmd: 'pnpm', args: ['run', 'test:scripts'] },
        { name: 'test-github-scripts', cmd: 'npx', args: ['vitest', 'run', '--config', '.github/scripts/vitest.config.mts', '__tests__/check-unwired-integration-checks.test.mjs'] },
        { name: 'perf-scale-guards', cmd: 'pnpm', args: ['--filter', '@memberjunction/testing-integration', 'exec', 'vitest', 'run', 'src/__tests__/perf-profiler.test.ts', 'src/__tests__/perf-scale-guards.test.ts'] },
        { name: 'graphql-dos-ceilings', cmd: 'pnpm', args: ['--filter', '@memberjunction/server', 'exec', 'vitest', 'run', 'src/__tests__/graphqlDosTelemetryPlugin.test.ts', 'src/__tests__/graphqlDosCeilings.test.ts'] },
    ];
    let passed = 0;
    let failed = 0;
    const failures = [];
    for (const step of steps) {
        const res = runCmd(step.cmd, step.args);
        if (res.ok) {
            passed++;
        } else {
            failed++;
            failures.push(`${step.name}: ${(res.stderr || res.stdout).trim().slice(0, 200)}`);
        }
    }
    return {
        status: failed === 0 ? 'passed' : 'failed',
        executed: steps.length,
        passed,
        failed,
        skipped: 0,
        durationMs: Date.now() - started,
        summary: `${passed}/${steps.length} Layer 1 guard & benchmark suites passed`,
        reason: failures.length > 0 ? failures.join(' | ') : undefined,
    };
}

/**
 * Parse suite summary counts strictly from the FINAL authoritative summary line (R2-08).
 * Never fabricates passes when counts cannot be parsed.
 */
export function ParseIntegrationSuiteSummary(outputText, exitOk) {
    // Strip ANSI escape codes, then pick the FINAL line containing both "passed" and "failed"
    // regardless of token validity so malformed final lines can never fall back to an earlier line.
    const clean = stripVTControlCharacters(String(outputText || ''));
    const candidateLines = clean
        .split(/\r\n|[\r\n]/)
        .map((l) => l.trim())
        .filter((l) => /\bpassed\b/i.test(l) && /\bfailed\b/i.test(l));
    if (candidateLines.length === 0) {
        return {
            malformedReceipt: true,
            status: 'failed',
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            reason: `Could not parse structured pass/fail counts from mj test suite output (exitOk=${exitOk})`,
        };
    }
    const finalLine = candidateLines[candidateLines.length - 1];
    // Extract complete whitespace-delimited tokens immediately preceding passed / failed / skipped
    const passTok = finalLine.match(/(?:^|\s)([^\s]+)\s+passed\b/i)?.[1];
    const failTok = finalLine.match(/(?:^|\s)([^\s]+)\s+failed\b/i)?.[1];
    const skipMatch = finalLine.match(/(?:^|\s)([^\s]+)\s+skipped\b/i);
    const skipTok = skipMatch ? skipMatch[1] : undefined;
    const isStrictUint = (tok) => /^\d+$/.test(String(tok ?? ''));
    if (!isStrictUint(passTok) || !isStrictUint(failTok) || (skipTok !== undefined && !isStrictUint(skipTok))) {
        return {
            malformedReceipt: true,
            status: 'failed',
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            reason: `Malformed final suite summary counts (passed=${String(passTok)}, failed=${String(failTok)}, skipped=${String(skipTok ?? '0')})`,
        };
    }
    const passed = Number(passTok);
    const failed = Number(failTok);
    const skipped = skipTok !== undefined ? Number(skipTok) : 0;
    const executed = passed + failed;
    const ok = exitOk && failed === 0 && executed > 0;
    return {
        malformedReceipt: false,
        status: ok ? 'passed' : 'failed',
        executed,
        passed,
        failed,
        skipped,
        reason: ok ? undefined : `exitOk=${exitOk}, passed=${passed}, failed=${failed}`,
    };
}

/**
 * Parse real test counts from downstream Vitest / Jest / Node-test / Turbo output (R2-06).
 * Fails closed (`malformedReceipt: true`) if 0 tests executed or counts are unparseable.
 */
export function ParseDownstreamTestOutput(stdout, stderr, exitOk) {
    const text = stripVTControlCharacters(`${stdout || ''}\n${stderr || ''}`);
    let passed = 0;
    let failed = 0;
    let matchedAny = false;

    // H-03: Scan EVERY summary line across Vitest/Jest (including failure-only lines), Node --test, and Mocha without short-circuiting.
    for (const line of text.split(/\r\n|[\r\n]/)) {
        const vitestLine = line.match(/^(?:[^\s]+:test:\s+)?\s*Tests:?\s+(.+)$/);
        if (vitestLine) {
            const body = vitestLine[1];
            const failM = body.match(/(?<![\w.\-+])(\d+)(?![\w.])\s+failed\b/i);
            const passM = body.match(/(?<![\w.\-+])(\d+)(?![\w.])\s+passed\b/i);
            if (failM || passM) {
                matchedAny = true;
                if (failM) failed += Number(failM[1]);
                if (passM) passed += Number(passM[1]);
            }
        }
    }

    const passMatches = [...text.matchAll(/ℹ\s+pass\s+(?<![\w.\-+])(\d+)(?![\w.])/g)];
    const failMatches = [...text.matchAll(/ℹ\s+fail\s+(?<![\w.\-+])(\d+)(?![\w.])/g)];
    if (passMatches.length > 0 || failMatches.length > 0) {
        matchedAny = true;
        for (const m of passMatches) passed += Number(m[1]);
        for (const m of failMatches) failed += Number(m[1]);
    }

    const passing = [...text.matchAll(/(?<![\w.\-+])(\d+)(?![\w.])\s+passing\b/gi)];
    const failing = [...text.matchAll(/(?<![\w.\-+])(\d+)(?![\w.])\s+failing\b/gi)];
    if (passing.length > 0 || failing.length > 0) {
        matchedAny = true;
        for (const m of passing) passed += Number(m[1]);
        for (const m of failing) failed += Number(m[1]);
    }

    if (!matchedAny) {
        return {
            malformedReceipt: true,
            executed: 0,
            passed: 0,
            failed: 1,
            reason: `Could not parse downstream test counts from runner output (exitOk=${exitOk})`,
        };
    }

    const executed = passed + failed;
    if (!exitOk && failed === 0) {
        return {
            malformedReceipt: false,
            executed: executed + 1,
            passed,
            failed: 1,
            reason: 'Downstream test runner exited non-zero despite 0 parsed failures',
        };
    }
    return {
        malformedReceipt: false,
        executed,
        passed,
        failed,
        reason: failed > 0 ? `${failed} downstream test(s) failed` : executed === 0 ? '0 downstream tests executed' : undefined,
    };
}

function runIntegrationDialect(label, env, opts) {
    const started = Date.now();
    const runEnv = {
        ...env,
        MJ_INTEGRATION_TEST: '1',
        RUN_AGENT_TESTS: '0',
        ...(opts.runMutationTests ? { RUN_MUTATION_TESTS: '1' } : {}),
    };

    if (opts.itSample && opts.itSample.length > 0) {
        let passed = 0;
        let failed = 0;
        const errors = [];
        for (const testName of opts.itSample) {
            const res = runCmd(process.execPath, ['packages/MJCLI/bin/run.js', 'test', 'run', testName], { env: runEnv });
            const hasPassedMarker = /Test completed:\s*Passed/i.test(res.stdout + '\n' + res.stderr);
            if (res.ok && hasPassedMarker) {
                passed++;
            } else {
                failed++;
                errors.push(`${testName} failed`);
            }
        }
        return {
            status: failed === 0 && passed > 0 ? 'passed' : 'failed',
            executed: passed + failed,
            passed,
            failed,
            skipped: 0,
            durationMs: Date.now() - started,
            summary: `${label}: ${passed}/${opts.itSample.length} targeted IT bundles passed`,
            reason: errors.length > 0 ? errors.join(', ') : undefined,
        };
    }

    const res = runCmd(
        process.execPath,
        ['packages/MJCLI/bin/run.js', 'test', 'suite', 'Integration Tests — Deterministic'],
        { env: runEnv, timeoutMs: 2_400_000 }
    );
    const parsed = ParseIntegrationSuiteSummary(`${res.stdout}\n${res.stderr}`, res.ok);
    return {
        ...parsed,
        durationMs: Date.now() - started,
        summary: `${label}: ${parsed.passed} passed, ${parsed.failed} failed, ${parsed.skipped} skipped`,
        reason: parsed.reason || (res.ok ? undefined : (res.stderr || res.stdout).trim().slice(-400)),
    };
}

/** List all registered *.check.mjs files strictly — fail closed if --list fails or returns 0 files (R2-03). */
function loadRegisteredHarnessFiles(env) {
    const listRes = runCmd(process.execPath, ['test-harnesses/integration.mjs', '--list'], { env });
    if (!listRes.ok) {
        return { ok: false, files: [], error: `test-harnesses/integration.mjs --list failed (exit=${listRes.code})` };
    }
    try {
        const listed = JSON.parse(listRes.stdout.trim());
        if (
            !listed ||
            !Number.isInteger(listed.total) ||
            listed.total <= 0 ||
            !Array.isArray(listed.checks) ||
            listed.checks.length !== listed.total
        ) {
            return {
                ok: false,
                files: [],
                error: `Malformed --list receipt: total=${String(listed?.total)} vs checks.length=${String(listed?.checks?.length)}`,
            };
        }
        const files = new Set();
        for (const entry of listed.checks) {
            if (!entry || typeof entry.file !== 'string' || !entry.file.endsWith('.check.mjs')) {
                return {
                    ok: false,
                    files: [],
                    error: `Malformed --list entry missing valid *.check.mjs file: ${JSON.stringify(entry)}`,
                };
            }
            files.add(entry.file);
        }
        return { ok: true, files: [...files] };
    } catch (err) {
        return { ok: false, files: [], error: `Malformed --list JSON: ${err.message}` };
    }
}

/**
 * Strictly evaluate a single test-harnesses/integration.mjs tier receipt (Astra H-07).
 * Unconditionally rejects non-zero exits and malformed/contradictory summary counts.
 */
export function EvaluateHarnessTierReceipt(tier, stdout, exitOk, exitCode = exitOk ? 0 : 1) {
    const raw = String(stdout || '');
    const marker = raw.lastIndexOf('\n{\n');
    let parsed = null;
    try {
        parsed = JSON.parse(marker >= 0 ? raw.slice(marker + 1) : raw.trim());
    } catch {
        parsed = null;
    }
    if (!parsed || !Array.isArray(parsed.results)) {
        return {
            executed: 0,
            passed: 0,
            failed: 1,
            malformedReceipt: true,
            executedFiles: [],
            errors: [`--tier ${tier}: unparseable JSON receipt (exitCode=${exitCode})`],
        };
    }

    const executedFiles = new Set();
    let executed = 0;
    let passed = 0;
    let failed = 0;
    let malformedReceipt = false;
    const errors = [];

    for (const r of parsed.results) {
        executed++;
        if (r?.file) executedFiles.add(r.file);
        if (r?.passed === true) {
            passed++;
        } else {
            failed++;
            errors.push(`${r?.check || 'unknown'}: ${String(r?.error || 'failed').slice(0, 120)}`);
        }
    }

    if (parsed.checksFailed !== undefined) {
        if (!Number.isInteger(parsed.checksFailed) || parsed.checksFailed < 0 || parsed.checksFailed !== failed) {
            malformedReceipt = true;
            if (failed === 0) failed = Math.max(1, Number.isInteger(parsed.checksFailed) && parsed.checksFailed > 0 ? parsed.checksFailed : 1);
            errors.push(`--tier ${tier}: malformed or contradictory checksFailed (${String(parsed.checksFailed)} vs ${failed} result failures)`);
        }
    }
    if (parsed.checksPassed !== undefined && (!Number.isInteger(parsed.checksPassed) || parsed.checksPassed !== passed)) {
        malformedReceipt = true;
        if (failed === 0) failed = 1;
        errors.push(`--tier ${tier}: contradictory checksPassed (${String(parsed.checksPassed)} vs ${passed})`);
    }
    if (parsed.checksRun !== undefined && (!Number.isInteger(parsed.checksRun) || parsed.checksRun !== executed)) {
        malformedReceipt = true;
        if (failed === 0) failed = 1;
        errors.push(`--tier ${tier}: contradictory checksRun (${String(parsed.checksRun)} vs ${executed})`);
    }
    if (!exitOk) {
        if (failed === 0) failed = 1;
        errors.push(`--tier ${tier} exited non-zero (${exitCode})`);
    }

    return { executed, passed, failed, malformedReceipt, executedFiles: [...executedFiles], errors };
}

async function runHarnessTiers(tiers, env, abortWatchers = []) {
    const executedFiles = new Set();
    let executed = 0;
    let passed = 0;
    let failed = 0;
    let malformedReceipt = false;
    const errors = [];

    for (const tier of tiers) {
        const res = await runCmdAsync(process.execPath, ['test-harnesses/integration.mjs', '--tier', tier], {
            env,
            timeoutMs: 900_000,
            abortWatchers,
        });
        const receipt = EvaluateHarnessTierReceipt(tier, res.stdout, res.ok, res.code);
        executed += receipt.executed;
        passed += receipt.passed;
        failed += receipt.failed;
        if (receipt.malformedReceipt) malformedReceipt = true;
        for (const f of receipt.executedFiles) executedFiles.add(f);
        errors.push(...receipt.errors);
    }

    return { executed, passed, failed, malformedReceipt, executedFiles, errors };
}

function selectPackageManager(pkgJson) {
    const pm = String(pkgJson?.packageManager ?? '').trim().toLowerCase();
    if (pm.startsWith('npm@')) {
        return { cmd: 'npm', installArgs: ['ci'], testArgs: ['test'] };
    }
    if (pm.startsWith('yarn@')) {
        return { cmd: 'yarn', installArgs: ['install', '--frozen-lockfile'], testArgs: ['test'] };
    }
    return { cmd: 'pnpm', installArgs: ['install', '--frozen-lockfile'], testArgs: ['test'] };
}

function resolveAppCheckoutDir(node, workspaceRoot) {
    if (node.id === 'mj') {
        return REPO_ROOT;
    }
    if (!workspaceRoot) {
        return null;
    }
    const candidate = path.join(workspaceRoot, node.id);
    return fs.existsSync(candidate) ? candidate : null;
}

function certifyDagApp(node, opts) {
    const started = Date.now();
    let repoDir = resolveAppCheckoutDir(node, opts.workspaceRoot);

    if (!repoDir) {
        if (opts.cloneMissing) {
            const targetDir = path.join(opts.workspaceRoot || path.join(opts.outDir, 'dag-clones'), node.id);
            fs.mkdirSync(path.dirname(targetDir), { recursive: true });
            const cloneRes = runCmd('gh', ['repo', 'clone', node.repository, targetDir, '--', '--depth=1']);
            if (!cloneRes.ok) {
                return {
                    id: node.id,
                    layer: node.layer,
                    role: node.role,
                    status: 'failed',
                    manifestValid: false,
                    durationMs: Date.now() - started,
                    reason: `Failed to clone ${node.repository}: ${cloneRes.stderr.trim().slice(0, 200)}`,
                };
            }
            // R2-05: Install locked dependencies in freshly cloned downstream repositories before running tests
            const pkgPath = path.join(targetDir, 'package.json');
            if (fs.existsSync(pkgPath)) {
                const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                const { cmd, installArgs } = selectPackageManager(pkgJson);
                const installRes = runCmd(cmd, installArgs, { cwd: targetDir, timeoutMs: 600_000 });
                if (!installRes.ok) {
                    return {
                        id: node.id,
                        layer: node.layer,
                        role: node.role,
                        status: 'failed',
                        manifestValid: false,
                        durationMs: Date.now() - started,
                        reason: `Dependency install failed (${cmd} ${installArgs.join(' ')}): ${(installRes.stderr || installRes.stdout).trim().slice(-250)}`,
                    };
                }
            }
            repoDir = targetDir;
        } else {
            return {
                id: node.id,
                layer: node.layer,
                role: node.role,
                status: 'missing',
                manifestValid: false,
                durationMs: Date.now() - started,
                reason: `Checkout not found under ${opts.workspaceRoot || '(no --workspace-root specified)'}`,
            };
        }
    }

    return certifyCheckedOutApp(node, repoDir, started);
}

function certifyCheckedOutApp(node, repoDir, started) {
    const migrationParity = InspectRepoMigrationParity(repoDir, node);
    const pkgPath = path.join(repoDir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            status: 'failed',
            manifestValid: false,
            migrationParity,
            durationMs: Date.now() - started,
            reason: `Missing package.json in ${repoDir}`,
        };
    }

    if (node.id === 'mj') {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            status: 'passed',
            manifestValid: true,
            migrationParity,
            durationMs: Date.now() - started,
            summary: `Core platform verified (SQL=${migrationParity.sqlMigrations}, PG=${migrationParity.pgMigrations})`,
        };
    }

    const manifestPath = path.join(repoDir, 'mj-app.json');
    let manifestValid = false;
    if (fs.existsSync(manifestPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            manifestValid = Boolean(parsed && typeof parsed.name === 'string' && parsed.manifestVersion);
        } catch {
            manifestValid = false;
        }
    }
    if (!manifestValid) {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            status: 'failed',
            manifestValid: false,
            migrationParity,
            durationMs: Date.now() - started,
            reason: `Missing or invalid mj-app.json in ${repoDir}`,
        };
    }

    const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const hasNodeModules = fs.existsSync(path.join(repoDir, 'node_modules'));
    if (!hasNodeModules || !pkgJson.scripts?.test) {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            status: 'failed',
            manifestValid,
            migrationParity,
            unit: { executed: 0, passed: 0, failed: 1, malformedReceipt: false },
            durationMs: Date.now() - started,
            reason: !hasNodeModules
                ? `Dependencies not installed (missing node_modules in ${repoDir})`
                : `Missing package.json test script in ${repoDir}`,
        };
    }

    const { cmd, testArgs } = selectPackageManager(pkgJson);
    const testRes = runCmd(cmd, testArgs, { cwd: repoDir, timeoutMs: 600_000 });
    const unit = ParseDownstreamTestOutput(testRes.stdout, testRes.stderr, testRes.ok);
    if (!testRes.ok || unit.malformedReceipt || unit.failed > 0 || unit.executed <= 0) {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            status: 'failed',
            manifestValid,
            migrationParity,
            unit,
            durationMs: Date.now() - started,
            reason: unit.reason || `Unit test suite failed (${cmd} ${testArgs.join(' ')}): ${(testRes.stderr || testRes.stdout).trim().slice(-250)}`,
        };
    }

    return {
        id: node.id,
        layer: node.layer,
        role: node.role,
        status: 'passed',
        manifestValid,
        migrationParity,
        unit,
        durationMs: Date.now() - started,
        summary: `Manifest=valid, Migrations=${migrationParity.sqlMigrations} SQL / ${migrationParity.pgMigrations} PG, Unit=${unit.passed} passed (${cmd})`,
    };
}

function isPortOccupied(port) {
    return new Promise((resolve) => {
        const socket = net.createConnection({ host: '127.0.0.1', port });
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('error', () => {
            socket.destroy();
            resolve(false);
        });
    });
}

function startExplorerStaticServer(distDir, port) {
    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            const rawUrl = (req.url || '/').split('?')[0];
            const safePath = path.normalize(rawUrl).replace(/^(\.\.(\/|\\|$))+/, '');
            let filePath = path.join(distDir, safePath === '/' ? 'index.html' : safePath);
            if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
                filePath = path.join(distDir, 'index.html');
            }
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
            fs.createReadStream(filePath).pipe(res);
        });
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
}

async function waitForUrlWithChildGuard(url, childState, label) {
    for (let i = 0; i < HEALTH_MAX_ATTEMPTS; i++) {
        if (childState.exited) {
            return { ok: false, reason: `${label} exited prematurely (code=${childState.code}, signal=${childState.signal})` };
        }
        try {
            const res = await fetch(url);
            if (res.ok) {
                return { ok: true };
            }
        } catch {
            // retry until ready
        }
        await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
    }
    return { ok: false, reason: `${label} failed to answer on ${url} within timeout` };
}

/** Terminate entire detached process group regardless of whether leader already exited (R2-01). */
async function terminateProcessGroup(proc, childState) {
    if (!proc || !proc.pid) {
        return;
    }
    try {
        process.kill(-proc.pid, 'SIGTERM');
    } catch {
        try { proc.kill('SIGTERM'); } catch { /* group gone */ }
    }
    const deadline = Date.now() + SHUTDOWN_WAIT_MS;
    while (!childState.exited && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
    }
    try {
        process.kill(-proc.pid, 'SIGKILL');
    } catch {
        try { proc.kill('SIGKILL'); } catch { /* group gone */ }
    }
}

/**
 * Parse Playwright JSON report strictly per required spec file (R2-09):
 * a completely skipped required spec file counts as MISSING (never covered).
 */
export function EvaluatePlaywrightJsonReport(rawJson, requiredSpecs, exitOk) {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const perFile = new Map();

    try {
        const report = JSON.parse(rawJson);
        const walkSuites = (suites, currentFile = null) => {
            for (const suite of suites || []) {
                const fileName = suite.file ? path.basename(suite.file) : currentFile;
                for (const spec of suite.specs || []) {
                    const specFile = spec.file ? path.basename(spec.file) : fileName;
                    for (const t of spec.tests || []) {
                        const lastResult = (t.results || []).at(-1);
                        const status = lastResult?.status || t.status;
                        const bucket = specFile
                            ? (perFile.get(specFile) ?? { passed: 0, failed: 0, skipped: 0 })
                            : null;
                        if (status === 'passed' || status === 'expected') {
                            passed++;
                            if (bucket) bucket.passed++;
                        } else if (status === 'skipped') {
                            skipped++;
                            if (bucket) bucket.skipped++;
                        } else {
                            failed++;
                            if (bucket) bucket.failed++;
                        }
                        if (specFile && bucket) perFile.set(specFile, bucket);
                    }
                }
                walkSuites(suite.suites, fileName);
            }
        };
        walkSuites(report.suites);
    } catch {
        return {
            status: 'failed',
            malformedReceipt: true,
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            missingRequiredSpecs: [...requiredSpecs],
            reason: 'Playwright produced unparseable JSON report',
        };
    }

    const missingRequiredSpecs = requiredSpecs.filter((s) => {
        const stats = perFile.get(path.basename(s));
        return !stats || stats.passed <= 0 || stats.failed > 0;
    });
    const ok = exitOk && passed > 0 && failed === 0 && missingRequiredSpecs.length === 0;
    return {
        status: ok ? 'passed' : 'failed',
        malformedReceipt: false,
        executed: passed + failed,
        passed,
        failed,
        skipped,
        missingRequiredSpecs,
        reason: ok ? undefined : `exitOk=${exitOk}, passed=${passed}, failed=${failed}, missingSpecs=[${missingRequiredSpecs.join(',')}]`,
    };
}

/**
 * Boot isolated MJAPI + MJExplorer once, execute live-api security checks (if requested)
 * AND async armed Playwright E2E specs, then reap entire process trees cleanly (R2-01, R2-02).
 */
/**
 * Idempotently ensure the standard clean-room Owner/Developer user (`admin@memberjunction.org`)
 * exists in the isolated SQL Server certification DB so MJLocalDevProvider authenticates cleanly.
 */
function ensureLocalDevAdminUser(sqlEnv) {
    const seedScript = `
        import { createRequire } from 'node:module';
        import path from 'node:path';
        const requireSql = createRequire(path.resolve('packages/SQLServerDataProvider/package.json'));
        const sql = requireSql('mssql');
        const pool = await sql.connect({
            server: process.env.SQL_HOST,
            port: Number(process.env.SQL_PORT),
            database: process.env.SQL_DB,
            user: process.env.SQL_USER,
            password: process.env.SQL_PASS,
            options: { trustServerCertificate: true, encrypt: false },
        });
        await pool.request().query(\`
            IF NOT EXISTS (SELECT 1 FROM __mj.[User] WHERE LOWER(Email) = 'admin@memberjunction.org')
            BEGIN
                DECLARE @uid UNIQUEIDENTIFIER = '11111111-1111-4111-8111-111111111101';
                INSERT INTO __mj.[User] (ID, Name, FirstName, LastName, Email, Type, IsActive)
                VALUES (@uid, 'Release Cert Admin', 'Release', 'Admin', 'admin@memberjunction.org', 'Owner', 1);
                INSERT INTO __mj.[UserRole] (ID, UserID, RoleID)
                SELECT NEWID(), @uid, ID FROM __mj.[Role] WHERE Name IN ('Developer', 'Integration', 'UI');
            END
        \`);
        await pool.close();
    `;
    return runCmd(process.execPath, ['--input-type=module', '-e', seedScript], {
        env: BuildSanitizedSubprocessEnv(process.env, {
            SQL_HOST: sqlEnv.DB_HOST,
            SQL_PORT: sqlEnv.DB_PORT,
            SQL_DB: sqlEnv.DB_DATABASE,
            SQL_USER: sqlEnv.DB_USERNAME,
            SQL_PASS: sqlEnv.DB_PASSWORD,
        }),
        timeoutMs: 30_000,
    });
}

async function runLiveApiAndBrowserStages(opts, sqlEnv, runLiveApiHarness) {
    const started = Date.now();
    const apiPort = opts.apiPort;
    const explorerPort = opts.explorerPort;
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const explorerUrl = `http://127.0.0.1:${explorerPort}`;
    const apiKey = process.env.MJ_API_KEY || 'relcert-e2e-api-key';

    if (await isPortOccupied(apiPort)) {
        const reason = `Port ${apiPort} is already occupied — refusing to certify against an unknown MJAPI process`;
        return {
            liveApiRes: runLiveApiHarness ? { executed: 0, passed: 0, failed: 1, malformedReceipt: false, executedFiles: new Set(), errors: [reason] } : null,
            browserLayer: { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: Date.now() - started, reason },
        };
    }
    if (!opts.skipE2e && (await isPortOccupied(explorerPort))) {
        const reason = `Port ${explorerPort} is already occupied — refusing to certify against an unknown MJExplorer process`;
        return {
            liveApiRes: runLiveApiHarness ? { executed: 0, passed: 0, failed: 1, malformedReceipt: false, executedFiles: new Set(), errors: [reason] } : null,
            browserLayer: { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: Date.now() - started, reason },
        };
    }

    ensureLocalDevAdminUser(sqlEnv);
    fs.mkdirSync(opts.outDir, { recursive: true });
    const apiLogFd = fs.openSync(path.join(opts.outDir, 'mjapi-e2e.log'), 'w');
    const apiState = { exited: false, code: null, signal: null };
    const apiProc = spawn(process.execPath, ['dist/index.js'], {
        cwd: path.join(REPO_ROOT, 'packages/MJAPI'),
        detached: true,
        env: {
            ...sqlEnv,
            DB_USERNAME: process.env.RELCERT_SQL_SVC_USER || sqlEnv.DB_USERNAME,
            DB_PASSWORD: process.env.RELCERT_SQL_SVC_PASSWORD || sqlEnv.DB_PASSWORD,
            GRAPHQL_PORT: String(apiPort),
            MJ_DEV_AUTH_ENABLED: 'true',
            MJ_DEV_AUTH_DEFAULT_EMAIL: 'admin@memberjunction.org',
            INBOX_HMAC_SECRET: process.env.INBOX_HMAC_SECRET || 'relcert-ephemeral-inbox-hmac-secret-32bytes-min',
            MJ_BASE_ENCRYPTION_KEY: process.env.MJ_BASE_ENCRYPTION_KEY || 'cmVsY2VydC1lcGhlbWVyYWwtYWVzMjU2LWtleS0zMmI=',
            NODE_ENV: 'development',
            MJ_API_KEY: apiKey,
        },
        stdio: ['ignore', apiLogFd, apiLogFd],
    });
    apiProc.once('exit', (code, signal) => {
        apiState.exited = true;
        apiState.code = code;
        apiState.signal = signal;
    });

    const builtDistDir = path.join(REPO_ROOT, 'packages/MJExplorer/dist/MJExplorer/browser');
    let staticServer = null;
    let explorerProc = null;
    let explorerLogFd = null;
    const explorerState = { exited: false, code: null, signal: null };

    try {
        const apiReady = await waitForUrlWithChildGuard(`${apiUrl}/healthcheck`, apiState, 'MJAPI');
        if (!apiReady.ok) {
            return {
                liveApiRes: runLiveApiHarness ? { executed: 0, passed: 0, failed: 1, malformedReceipt: false, executedFiles: new Set(), errors: [apiReady.reason] } : null,
                browserLayer: { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: Date.now() - started, reason: apiReady.reason },
            };
        }

        // Run live-api harness tier while isolated MJAPI is up (R2-02)
        let liveApiRes = null;
        if (runLiveApiHarness) {
            liveApiRes = await runHarnessTiers(
                ['live-api'],
                { ...sqlEnv, GRAPHQL_PORT: String(apiPort), MJAPI_URL: `${apiUrl}/`, MJ_API_KEY: apiKey },
                [{ label: 'MJAPI', state: apiState, proc: apiProc }]
            );
        }

        if (opts.skipE2e) {
            return {
                liveApiRes,
                browserLayer: { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, durationMs: 0, reason: '--skip-e2e specified' },
            };
        }

        const browserStart = Date.now();
        const hasMatchingStaticBuild = (() => {
            if (!fs.existsSync(path.join(builtDistDir, 'index.html'))) return false;
            try {
                const jsFiles = fs.readdirSync(builtDistDir).filter((f) => f.endsWith('.js'));
                return jsFiles.some((f) => fs.readFileSync(path.join(builtDistDir, f), 'utf8').includes(`127.0.0.1:${apiPort}`));
            } catch {
                return false;
            }
        })();
        if (hasMatchingStaticBuild) {
            staticServer = await startExplorerStaticServer(builtDistDir, explorerPort);
        } else {
            explorerLogFd = fs.openSync(path.join(opts.outDir, 'mjexplorer-e2e.log'), 'w');
            explorerProc = spawn('pnpm', ['exec', 'ng', 'serve', '--port', String(explorerPort), '--host', '127.0.0.1'], {
                cwd: path.join(REPO_ROOT, 'packages/MJExplorer'),
                detached: true,
                env: BuildSanitizedSubprocessEnv(process.env, { NODE_OPTIONS: '--max-old-space-size=16384' }),
                stdio: ['ignore', explorerLogFd, explorerLogFd],
            });
            explorerProc.once('exit', (code, signal) => {
                explorerState.exited = true;
                explorerState.code = code;
                explorerState.signal = signal;
            });
            const expReady = await waitForUrlWithChildGuard(explorerUrl, explorerState, 'MJExplorer');
            if (!expReady.ok) {
                return {
                    liveApiRes,
                    browserLayer: { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: Date.now() - browserStart, reason: expReady.reason },
                };
            }
        }

        const abortWatchers = [{ label: 'MJAPI', state: apiState, proc: apiProc }];
        if (explorerProc) abortWatchers.push({ label: 'MJExplorer', state: explorerState, proc: explorerProc });

        // R2-01: Async Playwright execution so in-process static Explorer server stays responsive!
        const pwReportPath = path.join(opts.outDir, 'playwright-results.json');
        fs.rmSync(pwReportPath, { force: true });
        const pwRes = await runCmdAsync(
            'npx',
            ['playwright', 'test', '--config', 'e2e/playwright.config.ts', '--reporter=json', ...opts.e2eSpecs],
            {
                env: BuildSanitizedSubprocessEnv(process.env, {
                    PW_BASE_URL: explorerUrl,
                    PW_API_URL: apiUrl,
                    PW_AUTH_MODE: 'local',
                    PLAYWRIGHT_JSON_OUTPUT_NAME: pwReportPath,
                }),
                timeoutMs: 900_000,
                abortWatchers,
            }
        );
        let pwRawJson = '';
        try {
            pwRawJson = fs.readFileSync(pwReportPath, 'utf8');
        } catch {
            pwRawJson = pwRes.stdout || '';
            fs.writeFileSync(pwReportPath, pwRawJson);
        }

        const evalRes = EvaluatePlaywrightJsonReport(pwRawJson, opts.e2eSpecs, pwRes.ok);
        return {
            liveApiRes,
            browserLayer: {
                ...evalRes,
                durationMs: Date.now() - browserStart,
                summary: `Armed Playwright E2E (${opts.e2eSpecs.join(', ')}): ${evalRes.passed} passed, ${evalRes.failed} failed, ${evalRes.skipped} skipped`,
                reason: evalRes.status === 'passed' ? undefined : (evalRes.reason || pwRes.stderr.trim().slice(-400)),
            },
        };
    } finally {
        if (staticServer) {
            await new Promise((r) => staticServer.close(() => r()));
        }
        await terminateProcessGroup(explorerProc, explorerState);
        await terminateProcessGroup(apiProc, apiState);
        fs.closeSync(apiLogFd);
        if (explorerLogFd !== null) fs.closeSync(explorerLogFd);
    }
}

async function main() {
    const startedAll = Date.now();
    const opts = ParseCliArgs(process.argv);

    AssertIsolatedDatabaseName(opts.sqlDb, 'SQL Server database');
    AssertIsolatedDatabaseName(opts.pgDb, 'PostgreSQL database');

    const manifest = LoadDagManifest();
    const profileIds = manifest.profiles[opts.profile] ?? [];
    const expectedProfilePlan = ResolveExecutionPlan(manifest, profileIds);
    const expectedDagAppIds = expectedProfilePlan.map((n) => n.id);
    const targetIds = opts.apps.length > 0 ? opts.apps : profileIds;
    const plan = ResolveExecutionPlan(manifest, targetIds);
    const diagnosticReasons = DetectDiagnosticReasons(opts, expectedDagAppIds);
    const certificationScope = diagnosticReasons.length > 0 ? 'diagnostic' : 'full';

    if (opts.dryRun) {
        console.log(
            JSON.stringify(
                {
                    dryRun: true,
                    certificationScope,
                    diagnosticReasons,
                    profile: opts.profile,
                    mode: opts.mode,
                    sqlDbIsolated: Boolean(opts.sqlDb),
                    pgDbIsolated: Boolean(opts.pgDb),
                    expectedDagAppIds,
                    plan: plan.map((n) => ({ id: n.id, layer: n.layer, dependsOn: n.dependsOn })),
                },
                null,
                2
            )
        );
        return;
    }

    const candidate = captureCandidateProvenance();
    const sqlEnv = buildSqlEnv(opts);
    const pgEnv = buildPgEnv(opts);
    const layers = {};
    let dbParity = null;

    // 1. Dual-DB Bootstrap & Parity
    const bootRes = runDualDbBootstrapAndParity(opts);
    layers.bootstrapDualDb = bootRes.layer;
    dbParity = bootRes.dbParity;

    // 2. Layer 1: Unit, Guards & Benchmarks
    if (opts.mode !== 'fail-fast' || layers.bootstrapDualDb.status === 'passed') {
        layers.layer1Unit = runLayer1UnitAndGuards();
    }

    // 3. Layer 2: SQL Server IT, PostgreSQL IT, and pre-API Security/RLS Check Harness tiers
    const harnessStart = Date.now();
    const regList = loadRegisteredHarnessFiles(sqlEnv);
    const preApiTiers = opts.harnessTiers.filter((t) => t !== 'live-api');
    const wantLiveApiTier = opts.harnessTiers.includes('live-api');
    let harnessAccum = { executed: 0, passed: 0, failed: 0, malformedReceipt: false, executedFiles: new Set(), errors: [] };

    if (opts.mode !== 'fail-fast' || layers.layer1Unit?.status === 'passed') {
        if (!regList.ok) {
            harnessAccum.malformedReceipt = true;
            harnessAccum.failed = 1;
            harnessAccum.errors.push(regList.error);
        } else if (preApiTiers.length > 0) {
            harnessAccum = await runHarnessTiers(preApiTiers, sqlEnv);
        }

        layers.layer2SqlServer = opts.skipSqlIt
            ? { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-sql-it specified' }
            : runIntegrationDialect('SQL Server', sqlEnv, opts);
        layers.layer2PostgreSql = opts.skipPgIt
            ? { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-pg-it specified' }
            : runIntegrationDialect('PostgreSQL', pgEnv, opts);
    }

    // 4. 7-Layer BizApps OpenApp DAG Walk
    const dagApps = [];
    for (const node of plan) {
        const appRes = certifyDagApp(node, opts);
        dagApps.push(appRes);
        if (opts.mode === 'fail-fast' && appRes.status === 'failed') {
            break;
        }
    }

    // 5. Layer 3 (+ live-api security harness tier if requested)
    if (opts.skipE2e && !wantLiveApiTier) {
        layers.layer3Browser = { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-e2e specified' };
    } else {
        const liveStage = await runLiveApiAndBrowserStages(opts, sqlEnv, wantLiveApiTier && regList.ok);
        layers.layer3Browser = liveStage.browserLayer;
        if (liveStage.liveApiRes) {
            harnessAccum.executed += liveStage.liveApiRes.executed;
            harnessAccum.passed += liveStage.liveApiRes.passed;
            harnessAccum.failed += liveStage.liveApiRes.failed;
            harnessAccum.malformedReceipt = harnessAccum.malformedReceipt || liveStage.liveApiRes.malformedReceipt;
            for (const f of liveStage.liveApiRes.executedFiles) harnessAccum.executedFiles.add(f);
            harnessAccum.errors.push(...liveStage.liveApiRes.errors);
        }
    }

    const missingFiles = regList.ok
        ? regList.files.filter((f) => !harnessAccum.executedFiles.has(f))
        : [];
    layers.layer2SecurityChecks = {
        status: !harnessAccum.malformedReceipt && harnessAccum.failed === 0 && harnessAccum.executed > 0 ? 'passed' : 'failed',
        malformedReceipt: harnessAccum.malformedReceipt,
        executed: harnessAccum.executed,
        passed: harnessAccum.passed,
        failed: harnessAccum.failed,
        skipped: 0,
        durationMs: Date.now() - harnessStart,
        coverage: regList.ok
            ? {
                  tiersRun: opts.harnessTiers,
                  executedFiles: harnessAccum.executedFiles.size,
                  totalRegisteredFiles: regList.files.length,
                  missingFiles,
              }
            : null,
        summary: `Security/domain harness (${opts.harnessTiers.join('+')}): ${harnessAccum.passed}/${harnessAccum.executed} passed (${harnessAccum.executedFiles.size}/${regList.files.length} distinct files)`,
        reason: harnessAccum.errors.length > 0 ? harnessAccum.errors.join(' | ').slice(0, 400) : undefined,
    };

    // 6. Evaluate Non-Compensatory Scorecard
    const scorecard = EvaluateReleaseScorecard({
        candidate,
        certificationScope,
        diagnosticReasons,
        mode: opts.mode,
        profile: opts.profile,
        expectedDagAppIds,
        totalDurationMs: Date.now() - startedAll,
        requireBrowser: !opts.skipE2e,
        requireAllDagRepos: !opts.allowMissingDagRepos,
        requireDownstreamPgParity: !opts.allowDownstreamPgGap,
        dbParity,
        layers,
        dagApps,
    });

    fs.mkdirSync(opts.outDir, { recursive: true });
    const jsonPath = opts.jsonOut || path.join(opts.outDir, 'release-clearance-scorecard.json');
    const mdPath = opts.mdOut || path.join(opts.outDir, 'release-clearance-scorecard.md');
    fs.writeFileSync(jsonPath, JSON.stringify(scorecard, null, 2) + '\n');
    fs.writeFileSync(mdPath, RenderScorecardMarkdown(scorecard));

    console.log(RenderScorecardMarkdown(scorecard));
    console.log(`Scorecard written:\n  JSON: ${jsonPath}\n  MD:   ${mdPath}`);

    const exitZero = scorecard.verdict === 'PASS' || (opts.diagnostic && scorecard.verdict === 'DIAGNOSTIC_PASS');
    process.exit(exitZero ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    await main();
}
