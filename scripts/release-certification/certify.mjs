#!/usr/bin/env node
/**
 * MemberJunction Automated Full-Stack Release Certification Runner.
 *
 * Orchestrates non-compensatory release clearance across:
 *   1. Fresh isolated SQL Server + PostgreSQL bootstrap, post-migration RLS setup & dual-DB parity probe
 *   2. Layer 1: Repo source guards, standards, orphan-check guard, unit tests (or commit-bound proof), perf/scale guards
 *   3. Layer 2: Dual-DB deterministic SQL Server + PostgreSQL integration suites (each with a dedicated non-exempt MJAPI)
 *      + all registered *.check.mjs security/domain checks across world, db (SQL & PG), and live-api tiers
 *   4. Downstream OpenApp DAG walk with candidate @memberjunction/* tarball injection & commit provenance
 *   5. Layer 3: Async Armed Playwright E2E against live isolated MJAPI + MJExplorer
 *   6. Machine-readable JSON + Markdown Release Clearance Scorecard (`PASS` | `DIAGNOSTIC_PASS` | `HOLD`)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import {
    InspectRepoMigrationParity,
    LoadDagManifest,
    ReadAppManifestDependencies,
    ResolveExecutionPlan,
    ResolveProfileTargetIds,
} from './dag.mjs';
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
const INTEGRATION_SUITE_TIMEOUT_MS = 4_500_000; // 75m upper bound for full single-process deterministic + mutation suite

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

/** Track detached child process groups and temporary env-file restores so SIGINT/SIGTERM cleans up synchronously. */
const activeChildGroups = new Set();
const activeEnvRestores = new Set();
let signalHandlersInstalled = false;

function restoreAllEnvBackupsSync() {
    for (const bk of [...activeEnvRestores]) {
        try {
            if (bk.prev === null) {
                fs.rmSync(bk.path, { force: true });
            } else {
                fs.writeFileSync(bk.path, bk.prev);
            }
        } catch {
            // best-effort sync restore on signal exit
        }
        activeEnvRestores.delete(bk);
    }
}

function installSignalCleanupHandlers() {
    if (signalHandlersInstalled) return;
    signalHandlersInstalled = true;
    const handleSignal = (sig) => {
        for (const entry of activeChildGroups) {
            if (entry.proc?.pid) {
                try { process.kill(-entry.proc.pid, 'SIGTERM'); } catch {
                    try { entry.proc.kill('SIGTERM'); } catch { /* already gone */ }
                }
            }
        }
        restoreAllEnvBackupsSync();
        process.exit(sig === 'SIGINT' ? 130 : 143);
    };
    process.on('SIGINT', () => handleSignal('SIGINT'));
    process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

/**
 * Strictly parse CLI arguments.
 * Supports both '--flag value' and '--flag=value', rejects unknown flags/positional args,
 * and NEVER falls back to ambient DB_DATABASE / PG_DATABASE environment variables.
 */
export function ParseCliArgs(argv, env = process.env) {
    const opts = {
        mode: 'full-report',
        profile: 'critical-chain',
        manifestPath: env.RELCERT_DAG_MANIFEST || null,
        apps: [],
        workspaceRoot: null,
        cloneMissing: false,
        diagnostic: false,
        allowMissingDagRepos: false,
        allowDownstreamPgGap: false,
        publishedDownstream: false,
        fullUnitTests: false,
        unitTestsReceipt: null,
        skipAllowlist: [],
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
        '--published-downstream',
        '--full-unit-tests',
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
        '--manifest',
        '--apps',
        '--workspace-root',
        '--unit-tests-receipt',
        '--skip-allowlist',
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
            else if (flag === '--published-downstream') opts.publishedDownstream = true;
            else if (flag === '--full-unit-tests') opts.fullUnitTests = true;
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
        else if (flag === '--manifest') opts.manifestPath = path.resolve(val);
        else if (flag === '--apps') opts.apps = val.split(',').map((s) => s.trim()).filter(Boolean);
        else if (flag === '--workspace-root') opts.workspaceRoot = path.resolve(val);
        else if (flag === '--unit-tests-receipt') opts.unitTestsReceipt = path.resolve(val);
        else if (flag === '--skip-allowlist') opts.skipAllowlist = val.split(',').map((s) => s.trim()).filter(Boolean);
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

/** Detect whether CLI flags or provenance narrow execution to a diagnostic run rather than full release certification. */
export function DetectDiagnosticReasons(opts, expectedProfileIds = [], context = {}) {
    const reasons = [];
    if (opts.diagnostic) reasons.push('--diagnostic');
    if (opts.skipBootstrap) reasons.push('--skip-bootstrap');
    if (opts.skipSqlIt) reasons.push('--skip-sql-it');
    if (opts.skipPgIt) reasons.push('--skip-pg-it');
    if (opts.skipE2e) reasons.push('--skip-e2e');
    if (!opts.runMutationTests) reasons.push('mutation tier disabled (--mutation not set)');
    if (opts.publishedDownstream) reasons.push('--published-downstream (downstream tests run against published npm packages)');
    if (opts.itSample && opts.itSample.length > 0) reasons.push(`--it-sample (${opts.itSample.length} tests)`);
    if (opts.allowMissingDagRepos) reasons.push('--allow-missing-dag-repos');
    if (opts.allowDownstreamPgGap) reasons.push('--allow-downstream-pg-gap');

    const hasDownstreamInProfile = expectedProfileIds.some((id) => id !== 'mj');
    if (opts.profile === 'core' || !hasDownstreamInProfile) {
        reasons.push(`profile '${opts.profile}' excludes downstream OpenApps`);
    }

    if (context.candidateDirty === true) {
        reasons.push('dirty working tree (uncommitted changes present)');
    }
    if (context.unitSuiteVerified === false) {
        reasons.push('full MJ unit test suite neither executed (--full-unit-tests) nor attested (--unit-tests-receipt)');
    }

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

const SENSITIVE_OR_AMBIENT_ENV_PATTERN = /^(?:DB_|PG_|PGHOST$|PGPORT$|PGDATABASE$|PGUSER$|PGPASSWORD$|PGSSLMODE$|PGSERVICE$|CODEGEN_DB_|MSSQL_|DATABASE_URL$|POSTGRES_URL$|SQL_CONNECTION_STRING$|GH_TOKEN$|GITHUB_TOKEN$|GH_DAG_CLONE_TOKEN$|RELCERT_|TURBO_TOKEN$|TURBO_REMOTE_CACHE_SIGNATURE_KEY$|TURBO_TEAM$|TURBO_API$|MJAPI_URL$|MJAPI_WS_URL$|GRAPHQL_PORT$|MJ_API_KEY$|MJ_API_DB_|MJ_API_PG_|REDIS_URL$|REDIS_HOST$|REDIS_PORT$|REDIS_PASSWORD$)/i;

/**
 * Strip ambient database, Redis, MJAPI, GitHub token, Turbo secret, and runner password variables
 * so no certification subprocess can inherit developer/staging/production targets or CI tokens.
 * Explicitly pins REDIS_URL='' so dotenv never re-populates a developer's .env Redis URL.
 */
export function BuildSanitizedSubprocessEnv(baseEnv = process.env, overrides = {}) {
    const clean = {};
    for (const [k, v] of Object.entries(baseEnv || {})) {
        if (SENSITIVE_OR_AMBIENT_ENV_PATTERN.test(k)) continue;
        if (v !== undefined) clean[k] = v;
    }
    return {
        ...clean,
        REDIS_URL: '',
        ...overrides,
    };
}

function generateEphemeralRuntimeEnv(apiPort) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const apiKey = `relcert-api-key-${crypto.randomBytes(16).toString('hex')}`;
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    return {
        apiKey,
        apiUrl,
        apiWsUrl: `ws://127.0.0.1:${apiPort}`,
        sharedEnv: {
            GRAPHQL_PORT: String(apiPort),
            MJAPI_URL: `${apiUrl}/`,
            MJAPI_WS_URL: `ws://127.0.0.1:${apiPort}/`,
            MJ_API_KEY: apiKey,
            MJ_BASE_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
            MJ_ARTIFACT_COLLAB_HMAC_SECRET: crypto.randomBytes(32).toString('hex'),
            MJ_FROZEN_BLOCK_HMAC_SECRET: crypto.randomBytes(32).toString('hex'),
            MJ_COMMS_HMAC_SECRET: crypto.randomBytes(32).toString('hex'),
            MJ_MAGIC_LINK_PRIVATE_KEY: Buffer.from(privateKey, 'utf8').toString('base64'),
            INBOX_HMAC_SECRET: crypto.randomBytes(32).toString('hex'),
            MJ_REST_API_ENABLED: 'true',
            MJ_ARTIFACT_GUEST_SHARING_ENABLED: 'true',
            MJ_DISABLE_TASK_GRAPH_DISPATCHER: '1',
            MJ_RLS_STAMPING_CENSUS: '1',
            MJ_DEFAULT_LOCAL_EMBEDDING_MODEL: 'all-MiniLM-L6-v2 (Local)',
        },
    };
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
 * Non-blocking async command runner that keeps the Node event loop free and waits for 'close'
 * (after stdout/stderr pipes fully drain) so structured JSON receipts are never truncated.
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
            for (const cleanup of watcherCleanups) cleanup();
            resolve({ ...result, durationMs: Date.now() - started });
        };

        child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish({ ok: false, code: 124, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs}ms` });
        }, timeoutMs);

        const checkAbortedWatcher = () => {
            for (const w of abortWatchers) {
                if (w.state.exited) {
                    return `Aborted: ${w.label} exited unexpectedly during execution (code=${w.state.code}, signal=${w.state.signal})`;
                }
            }
            return null;
        };

        const watcher = setInterval(() => {
            const abortReason = checkAbortedWatcher();
            if (abortReason) {
                child.kill('SIGTERM');
                finish({ ok: false, code: 1, stdout, stderr: `${stderr}\n${abortReason}` });
            }
        }, 500);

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

        child.once('error', (err) => {
            finish({ ok: false, code: 1, stdout, stderr: `${stderr}\n${err.message}` });
        });

        // Listen to 'close' (not 'exit') so stdout/stderr pipes drain completely before resolving
        child.once('close', (code, signal) => {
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
    const statusOut = runCmd('git', ['status', '--porcelain']).stdout;
    const dirtyLines = statusOut.split('\n').map((l) => l.trim()).filter(Boolean);
    return {
        repository: 'MemberJunction/MJ',
        sha,
        branch,
        dirty: dirtyLines.length > 0,
        dirtyFileCount: dirtyLines.length,
        nodeVersion: process.version,
        platform: process.platform,
    };
}

function buildSqlEnv(opts, runtimeEnv = {}) {
    const sqlUser = process.env.RELCERT_SQL_USER || 'sa';
    const sqlPass = process.env.RELCERT_SQL_PASSWORD || '';
    const sqlSvcUser = process.env.RELCERT_SQL_SVC_USER || sqlUser;
    const sqlSvcPass = process.env.RELCERT_SQL_SVC_PASSWORD || sqlPass;
    return BuildSanitizedSubprocessEnv(process.env, {
        ...runtimeEnv,
        DB_PLATFORM: 'sqlserver',
        DB_HOST: process.env.RELCERT_SQL_HOST || '127.0.0.1',
        DB_PORT: String(process.env.RELCERT_SQL_PORT || 1433),
        DB_DATABASE: opts.sqlDb,
        DB_USERNAME: sqlUser,
        DB_PASSWORD: sqlPass,
        CODEGEN_DB_USERNAME: sqlUser,
        CODEGEN_DB_PASSWORD: sqlPass,
        MJ_API_DB_USERNAME: sqlSvcUser,
        MJ_API_DB_PASSWORD: sqlSvcPass,
        DB_TRUST_SERVER_CERTIFICATE: 'true',
    });
}

function buildPgEnv(opts, runtimeEnv = {}) {
    const pgHost = process.env.RELCERT_PG_HOST || '127.0.0.1';
    const pgPort = String(process.env.RELCERT_PG_PORT || 5432);
    const pgUser = process.env.RELCERT_PG_USER || 'postgres';
    const pgPass = process.env.RELCERT_PG_PASSWORD || '';
    const pgSvcUser = process.env.RELCERT_PG_SVC_USER || pgUser;
    const pgSvcPass = process.env.RELCERT_PG_SVC_PASSWORD || pgPass;
    return BuildSanitizedSubprocessEnv(process.env, {
        ...runtimeEnv,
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
        PGHOST: pgHost,
        PGPORT: pgPort,
        PGDATABASE: opts.pgDb,
        PGUSER: pgUser,
        PGPASSWORD: pgPass,
        CODEGEN_DB_USERNAME: pgUser,
        CODEGEN_DB_PASSWORD: pgPass,
        MJ_API_DB_USERNAME: pgSvcUser,
        MJ_API_DB_PASSWORD: pgSvcPass,
        MJ_API_PG_USERNAME: pgSvcUser,
        MJ_API_PG_PASSWORD: pgSvcPass,
    });
}

/**
 * Grant post-migration SQL Server RLS bypass to the admin login and required schema/role grants
 * to the non-exempt MJAPI service login (matching integration.yml's provision-login.sh).
 */
function provisionPostMigrateSqlRoles(sqlEnv) {
    const sqlPkgPath = path.join(REPO_ROOT, 'packages/SQLServerDataProvider/package.json');
    const script = `
        import { createRequire } from 'node:module';
        const sql = createRequire(${JSON.stringify(sqlPkgPath)})('mssql');
        const escId = (id) => String(id).replace(/]/g, ']]');
        const adminUser = escId(process.env.SQL_ADMIN_USER);
        const svcUser = escId(process.env.SQL_SVC_USER);
        const pool = await sql.connect({
            server: process.env.SQL_HOST,
            port: Number(process.env.SQL_PORT),
            database: process.env.SQL_DB,
            user: process.env.SQL_ADMIN_USER,
            password: process.env.SQL_ADMIN_PASS,
            options: { trustServerCertificate: true, encrypt: false },
        });
        await pool.request().query(\`
            IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NOT NULL
                ALTER ROLE [mj_rls_bypass] ADD MEMBER [\${adminUser}];
            IF DATABASE_PRINCIPAL_ID(N'\${svcUser}') IS NOT NULL
            BEGIN
                GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[__mj] TO [\${svcUser}];
                IF DATABASE_PRINCIPAL_ID(N'cdp_UI') IS NOT NULL ALTER ROLE [cdp_UI] ADD MEMBER [\${svcUser}];
                IF DATABASE_PRINCIPAL_ID(N'cdp_Developer') IS NOT NULL ALTER ROLE [cdp_Developer] ADD MEMBER [\${svcUser}];
                IF DATABASE_PRINCIPAL_ID(N'cdp_Integration') IS NOT NULL ALTER ROLE [cdp_Integration] ADD MEMBER [\${svcUser}];
            END
        \`);
        await pool.close();
    `;
    return runCmd(process.execPath, ['--input-type=module', '-e', script], {
        env: BuildSanitizedSubprocessEnv(process.env, {
            SQL_HOST: sqlEnv.DB_HOST,
            SQL_PORT: sqlEnv.DB_PORT,
            SQL_DB: sqlEnv.DB_DATABASE,
            SQL_ADMIN_USER: sqlEnv.DB_USERNAME,
            SQL_ADMIN_PASS: sqlEnv.DB_PASSWORD,
            SQL_SVC_USER: sqlEnv.MJ_API_DB_USERNAME,
        }),
        timeoutMs: 60_000,
    });
}

/**
 * Grant post-migration PostgreSQL schema, table, function, sequence, default-privilege, and cdp_*
 * role grants to the non-exempt MJAPI service role (matching integration.yml).
 */
function provisionPostMigratePgRoles(pgEnv) {
    const pgPkgPath = path.join(REPO_ROOT, 'packages/PostgreSQLDataProvider/package.json');
    const script = `
        import { createRequire } from 'node:module';
        const pg = createRequire(${JSON.stringify(pgPkgPath)})('pg');
        const qId = (id) => '"' + String(id).replace(/"/g, '""') + '"';
        const db = qId(process.env.PG_TARGET_DB);
        const admin = qId(process.env.PG_ADMIN_USER);
        const svc = qId(process.env.PG_SVC_USER);
        const pool = new pg.Pool({
            host: process.env.PG_TARGET_HOST,
            port: Number(process.env.PG_TARGET_PORT),
            database: process.env.PG_TARGET_DB,
            user: process.env.PG_ADMIN_USER,
            password: process.env.PG_ADMIN_PASS,
        });
        await pool.query(\`
            GRANT CONNECT, TEMPORARY ON DATABASE \${db} TO \${svc};
            GRANT USAGE ON SCHEMA "__mj" TO \${svc};
            GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "__mj" TO \${svc};
            GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "__mj" TO \${svc};
            GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "__mj" TO \${svc};
            ALTER DEFAULT PRIVILEGES FOR ROLE \${admin} IN SCHEMA "__mj" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO \${svc};
            ALTER DEFAULT PRIVILEGES FOR ROLE \${admin} IN SCHEMA "__mj" GRANT EXECUTE ON FUNCTIONS TO \${svc};
            ALTER DEFAULT PRIVILEGES FOR ROLE \${admin} IN SCHEMA "__mj" GRANT USAGE, SELECT ON SEQUENCES TO \${svc};
            GRANT "cdp_UI", "cdp_Developer", "cdp_Integration" TO \${svc};
        \`);
        await pool.end();
    `;
    return runCmd(process.execPath, ['--input-type=module', '-e', script], {
        env: BuildSanitizedSubprocessEnv(process.env, {
            PG_TARGET_HOST: pgEnv.PG_HOST,
            PG_TARGET_PORT: pgEnv.PG_PORT,
            PG_TARGET_DB: pgEnv.PG_DATABASE,
            PG_ADMIN_USER: pgEnv.PG_USERNAME,
            PG_ADMIN_PASS: pgEnv.PG_PASSWORD,
            PG_SVC_USER: pgEnv.MJ_API_PG_USERNAME,
        }),
        timeoutMs: 60_000,
    });
}

function runDualDbBootstrapAndParity(opts, sqlEnv, pgEnv) {
    const started = Date.now();
    const failBoot = (reason) => ({
        layer: {
            status: 'failed',
            executed: 1,
            passed: 0,
            failed: 1,
            skipped: 0,
            durationMs: Date.now() - started,
            reason,
        },
        dbParity: null,
    });

    if (!opts.skipBootstrap) {
        const dbSpecs = [
            {
                label: 'SQL Server',
                env: sqlEnv,
                svcEnv: { ...sqlEnv, DB_USERNAME: sqlEnv.MJ_API_DB_USERNAME, DB_PASSWORD: sqlEnv.MJ_API_DB_PASSWORD },
                provisionRoles: () => provisionPostMigrateSqlRoles(sqlEnv),
            },
            {
                label: 'PostgreSQL',
                env: pgEnv,
                svcEnv: {
                    ...pgEnv,
                    DB_USERNAME: pgEnv.MJ_API_PG_USERNAME,
                    DB_PASSWORD: pgEnv.MJ_API_PG_PASSWORD,
                    PG_USERNAME: pgEnv.MJ_API_PG_USERNAME,
                    PG_PASSWORD: pgEnv.MJ_API_PG_PASSWORD,
                    PGUSER: pgEnv.MJ_API_PG_USERNAME,
                    PGPASSWORD: pgEnv.MJ_API_PG_PASSWORD,
                },
                provisionRoles: () => provisionPostMigratePgRoles(pgEnv),
            },
        ];

        for (const spec of dbSpecs) {
            const migRes = runCmd(process.execPath, ['packages/MJCLI/bin/run.js', 'migrate'], { env: spec.env });
            if (!migRes.ok) {
                return failBoot(`${spec.label} migrate failed: ${(migRes.stderr || migRes.stdout).trim().slice(0, 300)}`);
            }
            const roleRes = spec.provisionRoles();
            if (!roleRes.ok) {
                return failBoot(`${spec.label} post-migrate role/RLS grant setup failed: ${(roleRes.stderr || roleRes.stdout).trim().slice(0, 300)}`);
            }
            // On cold SQL Server databases, the first migrate creates mj_rls_bypass before the admin login
            // is a member; run a second migrate pass (matching integration.yml) so RLS policies compile cleanly.
            if (spec.label === 'SQL Server') {
                const mig2Res = runCmd(process.execPath, ['packages/MJCLI/bin/run.js', 'migrate'], { env: spec.env });
                if (!mig2Res.ok) {
                    return failBoot(`${spec.label} post-role migrate pass failed: ${(mig2Res.stderr || mig2Res.stdout).trim().slice(0, 300)}`);
                }
            }
            const rlsCheckRes = runCmd(process.execPath, ['packages/MJCLI/bin/run.js', 'rls', 'check'], { env: spec.svcEnv });
            if (!rlsCheckRes.ok) {
                return failBoot(`${spec.label} mj rls check (post-migrate svc login) failed: ${(rlsCheckRes.stderr || rlsCheckRes.stdout).trim().slice(0, 300)}`);
            }
            for (const cliArgs of [
                ['packages/MJCLI/bin/run.js', 'sync', 'push', '--dir=metadata', '--ci'],
                ['packages/MJCLI/bin/run.js', 'sync', 'push', '--dir=metadata-optional/integration-test', '--ci'],
                ['packages/MJCLI/bin/run.js', 'rls', 'reconcile', '--mode=sensitive', '--skip-classify'],
            ]) {
                const res = runCmd(process.execPath, cliArgs, { env: spec.env });
                if (!res.ok) {
                    return failBoot(`${spec.label} ${cliArgs.slice(1).join(' ')} failed: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
                }
            }
            const postReconcileRls = runCmd(process.execPath, ['packages/MJCLI/bin/run.js', 'rls', 'check'], { env: spec.svcEnv });
            if (!postReconcileRls.ok) {
                return failBoot(`${spec.label} mj rls check (post-reconcile svc login) failed: ${(postReconcileRls.stderr || postReconcileRls.stdout).trim().slice(0, 300)}`);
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
    const ok =
        metrics.entityCountDelta === 0 &&
        metrics.sqlEntityCount > 0 &&
        metrics.sqlTableCount > 0 &&
        metrics.sqlTableCount === metrics.pgTableCount &&
        metrics.pgRlsPolicyCount > 0;
    return {
        ok,
        error: ok
            ? null
            : `Dual-DB parity mismatch: SQL=${metrics.sqlEntityCount} entities/${metrics.sqlTableCount} tables vs PG=${metrics.pgEntityCount} entities/${metrics.pgTableCount} tables (PG RLS=${metrics.pgRlsPolicyCount})`,
        summary: `SQL=${metrics.sqlEntityCount} entities (${metrics.sqlTableCount} tables) / PG=${metrics.pgEntityCount} entities (${metrics.pgTableCount} tables, PG RLS policies=${metrics.pgRlsPolicyCount})`,
        metrics,
    };
}

/** Read and validate a commit-bound MJ unit-test proof receipt JSON file with structured counts. */
export function ReadUnitTestsReceipt(receiptPath, expectedSha) {
    if (!receiptPath) {
        return { verified: false, passed: 0, failed: 0, skipped: 0, allowlistedSkips: [], reason: 'no --unit-tests-receipt supplied' };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
        const sha = typeof parsed?.sha === 'string' ? parsed.sha.trim() : '';
        const status = typeof parsed?.status === 'string' ? parsed.status.trim().toLowerCase() : '';
        const passed = parsed?.passed;
        const failed = parsed?.failed;
        const skipped = parsed?.skipped;
        const allowlistedSkips = Array.isArray(parsed?.allowlistedSkips)
            ? parsed.allowlistedSkips.filter((s) => typeof s === 'string' && s.trim().length > 0)
            : [];
        if (!sha || status !== 'passed') {
            return { verified: false, sha, passed: 0, failed: 0, skipped: 0, allowlistedSkips: [], reason: `receipt status='${status}' sha='${sha}'` };
        }
        if (expectedSha && sha !== expectedSha) {
            return { verified: false, sha, passed: 0, failed: 0, skipped: 0, allowlistedSkips: [], reason: `receipt SHA '${sha}' !== candidate SHA '${expectedSha}'` };
        }
        if (
            !Number.isInteger(passed) || passed <= 0 ||
            !Number.isInteger(failed) || failed !== 0 ||
            !Number.isInteger(skipped) || skipped < 0
        ) {
            return {
                verified: false,
                sha,
                passed: Number.isInteger(passed) ? passed : 0,
                failed: Number.isInteger(failed) ? failed : 1,
                skipped: Number.isInteger(skipped) ? skipped : 0,
                allowlistedSkips,
                reason: `unit-tests receipt missing valid counts (passed=${String(passed)}, failed=${String(failed)}, skipped=${String(skipped)})`,
            };
        }
        return {
            verified: true,
            sha,
            passed,
            failed,
            skipped,
            allowlistedSkips,
            workflow: parsed.workflow || 'external-receipt',
            runId: parsed.runId || null,
        };
    } catch (err) {
        return { verified: false, passed: 0, failed: 0, skipped: 0, allowlistedSkips: [], reason: `failed to read unit-tests receipt: ${err.message}` };
    }
}

function runLayer1UnitAndGuards(opts, candidateSha) {
    const started = Date.now();
    const steps = [
        { name: 'check-guards', cmd: 'bash', args: ['.github/scripts/check-guards.sh'], parseTestCounts: false },
        { name: 'check-standards', cmd: 'pnpm', args: ['run', 'check:standards'], parseTestCounts: false },
        { name: 'check-unwired-integration-checks', cmd: process.execPath, args: ['.github/scripts/check-unwired-integration-checks.mjs'], parseTestCounts: false },
        { name: 'check-regression-suite', cmd: process.execPath, args: ['.github/scripts/check-regression-suite.mjs'], parseTestCounts: false },
        { name: 'test-scripts', cmd: 'pnpm', args: ['run', 'test:scripts'], parseTestCounts: true },
        { name: 'test-github-scripts', cmd: 'pnpm', args: ['exec', 'vitest', 'run', '--config', '.github/scripts/vitest.config.mts', '__tests__/check-unwired-integration-checks.test.mjs'], parseTestCounts: true },
        { name: 'perf-scale-guards', cmd: 'pnpm', args: ['--filter', '@memberjunction/testing-integration', 'exec', 'vitest', 'run', 'src/__tests__/perf-profiler.test.ts', 'src/__tests__/perf-scale-guards.test.ts'], parseTestCounts: true },
        { name: 'graphql-dos-ceilings', cmd: 'pnpm', args: ['--filter', '@memberjunction/server', 'exec', 'vitest', 'run', 'src/__tests__/graphqlDosTelemetryPlugin.test.ts', 'src/__tests__/graphqlDosCeilings.test.ts'], parseTestCounts: true },
    ];
    if (opts.fullUnitTests) {
        steps.push({ name: 'mj-full-unit-tests', cmd: 'pnpm', args: ['run', 'test'], parseTestCounts: true });
    }

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const failures = [];
    let fullSuiteProof = { verified: false, sha: candidateSha, passed: 0, failed: 0, skipped: 0, allowlistedSkips: [], source: 'in-run' };

    for (const step of steps) {
        const res = runCmd(step.cmd, step.args, { timeoutMs: step.name === 'mj-full-unit-tests' ? 3_600_000 : 1_800_000 });
        if (step.parseTestCounts) {
            const counts = ParseDownstreamTestOutput(res.stdout, res.stderr, res.ok);
            skipped += counts.skipped;
            if (step.name === 'mj-full-unit-tests') {
                fullSuiteProof = {
                    verified: res.ok && !counts.malformedReceipt && counts.passed > 0 && counts.failed === 0,
                    sha: candidateSha,
                    passed: counts.passed,
                    failed: counts.failed,
                    skipped: counts.skipped,
                    allowlistedSkips: [],
                    source: 'in-run',
                };
            }
            if (res.ok && !counts.malformedReceipt && counts.failed === 0 && counts.passed > 0) {
                passed++;
            } else {
                failed++;
                failures.push(`${step.name}: ${counts.reason || (res.stderr || res.stdout).trim().slice(0, 200)}`);
            }
        } else if (res.ok) {
            passed++;
        } else {
            failed++;
            failures.push(`${step.name}: ${(res.stderr || res.stdout).trim().slice(0, 200)}`);
        }
    }

    const unitSuiteProof = opts.fullUnitTests
        ? fullSuiteProof
        : ReadUnitTestsReceipt(opts.unitTestsReceipt, candidateSha);
    if (!opts.fullUnitTests && unitSuiteProof.skipped > 0) {
        skipped += unitSuiteProof.skipped;
    }

    return {
        status: failed === 0 ? 'passed' : 'failed',
        executed: steps.length,
        passed,
        failed,
        skipped,
        allowlistedSkips: unitSuiteProof.allowlistedSkips || [],
        unitSuiteProof,
        durationMs: Date.now() - started,
        summary: `${passed}/${steps.length} Layer 1 guard & test suites passed (skipped=${skipped}, fullUnitProof=${unitSuiteProof.verified ? 'verified' : 'unverified'})`,
        reason: failures.length > 0 ? failures.join(' | ') : undefined,
    };
}

/**
 * Collapse terminal carriage-return (`\r`) progress redraws so each logical line retains
 * only the final redrawn text before `\n` (never double-counting redraws).
 */
function collapseCarriageReturnRedraws(text) {
    return String(text || '')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => {
            if (!line.includes('\r')) return line;
            const segments = line.split('\r');
            // Walk backward to find the last non-empty redrawn segment
            for (let i = segments.length - 1; i >= 0; i--) {
                if (segments[i].trim().length > 0) return segments[i];
            }
            return '';
        });
}

/**
 * Parse suite summary counts strictly from the FINAL authoritative summary line.
 * Never fabricates passes when counts cannot be parsed.
 */
export function ParseIntegrationSuiteSummary(outputText, exitOk) {
    const clean = stripVTControlCharacters(String(outputText || ''));
    const candidateLines = collapseCarriageReturnRedraws(clean)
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
        reason: ok ? undefined : `exitOk=${exitOk}, passed=${passed}, failed=${failed}, skipped=${skipped}`,
    };
}

/**
 * Parse real test counts (passed, failed, skipped) from downstream Vitest / Jest / Node-test /
 * Mocha / Turbo / `pnpm -r` output. Properly collapses `\r` progress redraws and fails closed
 * (`malformedReceipt: true`) if 0 tests executed or counts are unparseable.
 */
export function ParseDownstreamTestOutput(stdout, stderr, exitOk) {
    const text = stripVTControlCharacters(`${stdout || ''}\n${stderr || ''}`);
    const lines = collapseCarriageReturnRedraws(text);
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let matchedAny = false;

    for (const line of lines) {
        // Handle plain lines, turbo prefixes (`pkg:test: Tests ...`), and pnpm -r prefixes (`packages/foo test: Tests ...` or `@scope/pkg test: Tests ...`)
        const vitestLine = line.match(/^(?:(?:[^\s]+:test:|[^\s]+\s+test:)\s+)?\s*Tests:?\s+(.+)$/);
        if (vitestLine) {
            const body = vitestLine[1];
            const failM = body.match(/(?<![\w.\-+])(\d+)(?![\w.])\s+failed\b/i);
            const passM = body.match(/(?<![\w.\-+])(\d+)(?![\w.])\s+passed\b/i);
            const skipMatches = [...body.matchAll(/(?<![\w.\-+])(\d+)(?![\w.])\s+(?:skipped|todo|pending)\b/gi)];
            if (failM || passM || skipMatches.length > 0) {
                matchedAny = true;
                if (failM) failed += Number(failM[1]);
                if (passM) passed += Number(passM[1]);
                for (const sm of skipMatches) skipped += Number(sm[1]);
            }
            continue;
        }

        const nodePass = line.match(/ℹ\s+pass\s+(?<![\w.\-+])(\d+)(?![\w.])/);
        if (nodePass) {
            matchedAny = true;
            passed += Number(nodePass[1]);
            continue;
        }
        const nodeFail = line.match(/ℹ\s+fail\s+(?<![\w.\-+])(\d+)(?![\w.])/);
        if (nodeFail) {
            matchedAny = true;
            failed += Number(nodeFail[1]);
            continue;
        }
        const nodeSkipOrTodo = line.match(/ℹ\s+(?:skipped|todo)\s+(?<![\w.\-+])(\d+)(?![\w.])/);
        if (nodeSkipOrTodo) {
            matchedAny = true;
            skipped += Number(nodeSkipOrTodo[1]);
            continue;
        }

        const mochaPass = line.match(/^\s*(?:(?:[^\s]+:test:|[^\s]+\s+test:)\s+)?(?<![\w.\-+])(\d+)(?![\w.])\s+passing\b/i);
        if (mochaPass) {
            matchedAny = true;
            passed += Number(mochaPass[1]);
            continue;
        }
        const mochaFail = line.match(/^\s*(?:(?:[^\s]+:test:|[^\s]+\s+test:)\s+)?(?<![\w.\-+])(\d+)(?![\w.])\s+failing\b/i);
        if (mochaFail) {
            matchedAny = true;
            failed += Number(mochaFail[1]);
            continue;
        }
        const mochaPend = line.match(/^\s*(?:(?:[^\s]+:test:|[^\s]+\s+test:)\s+)?(?<![\w.\-+])(\d+)(?![\w.])\s+pending\b/i);
        if (mochaPend) {
            matchedAny = true;
            skipped += Number(mochaPend[1]);
        }
    }

    if (!matchedAny) {
        return {
            malformedReceipt: true,
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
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
            skipped,
            reason: 'Downstream test runner exited non-zero despite 0 parsed failures',
        };
    }
    return {
        malformedReceipt: false,
        executed,
        passed,
        failed,
        skipped,
        reason: failed > 0 ? `${failed} downstream test(s) failed` : executed === 0 ? '0 downstream tests executed' : undefined,
    };
}

/** Boot an isolated MJAPI process against either SQL Server or PostgreSQL using its non-exempt service login. */
async function startIsolatedMjApi(label, dbEnv, apiPort, logPath, extraEnv = {}) {
    if (await isPortOccupied(apiPort)) {
        return { ok: false, reason: `Port ${apiPort} is already occupied — refusing to certify ${label} against an unknown MJAPI process` };
    }
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const logFd = fs.openSync(logPath, 'w');
    const state = { exited: false, code: null, signal: null };
    const isPg = dbEnv.DB_PLATFORM === 'postgresql';
    const svcUser = isPg ? dbEnv.MJ_API_PG_USERNAME : dbEnv.MJ_API_DB_USERNAME;
    const svcPass = isPg ? dbEnv.MJ_API_PG_PASSWORD : dbEnv.MJ_API_DB_PASSWORD;
    const procEnv = {
        ...dbEnv,
        DB_USERNAME: svcUser,
        DB_PASSWORD: svcPass,
        ...(isPg ? { PG_USERNAME: svcUser, PG_PASSWORD: svcPass, PGUSER: svcUser, PGPASSWORD: svcPass } : {}),
        GRAPHQL_PORT: String(apiPort),
        ...extraEnv,
    };
    const proc = spawn(process.execPath, ['dist/index.js'], {
        cwd: path.join(REPO_ROOT, 'packages/MJAPI'),
        detached: true,
        env: procEnv,
        stdio: ['ignore', logFd, logFd],
    });
    const groupEntry = { proc, state };
    activeChildGroups.add(groupEntry);
    proc.once('exit', (code, signal) => {
        state.exited = true;
        state.code = code;
        state.signal = signal;
    });

    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const ready = await waitForUrlWithChildGuard(`${apiUrl}/healthcheck`, state, label);
    const stop = async () => {
        await terminateProcessGroup(proc, state);
        activeChildGroups.delete(groupEntry);
        fs.closeSync(logFd);
    };
    if (!ready.ok) {
        await stop();
        return { ok: false, reason: ready.reason };
    }
    return { ok: true, proc, state, apiUrl, stop };
}

async function runIntegrationDialect(label, env, opts, abortWatchers = []) {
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
            const res = await runCmdAsync(process.execPath, ['packages/MJCLI/bin/run.js', 'test', 'run', testName], {
                env: runEnv,
                timeoutMs: 900_000,
                abortWatchers,
            });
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

    const res = await runCmdAsync(
        process.execPath,
        ['packages/MJCLI/bin/run.js', 'test', 'suite', 'Integration Tests — Deterministic'],
        { env: runEnv, timeoutMs: INTEGRATION_SUITE_TIMEOUT_MS, abortWatchers }
    );
    const parsed = ParseIntegrationSuiteSummary(`${res.stdout}\n${res.stderr}`, res.ok);
    return {
        ...parsed,
        durationMs: Date.now() - started,
        summary: `${label}: ${parsed.passed} passed, ${parsed.failed} failed, ${parsed.skipped} skipped`,
        reason: parsed.reason || (res.ok ? undefined : (res.stderr || res.stdout).trim().slice(-400)),
    };
}

/** List all registered *.check.mjs files strictly — fail closed if --list fails or returns 0 files. */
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
 * Strictly evaluate a single test-harnesses/integration.mjs tier receipt.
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
        return { kind: 'npm', cmd: 'npm', installArgs: ['ci'], overrideInstallArgs: ['install', '--no-audit', '--no-fund'], testArgs: ['test'] };
    }
    if (pm.startsWith('yarn@')) {
        return { kind: 'yarn', cmd: 'yarn', installArgs: ['install', '--frozen-lockfile'], overrideInstallArgs: ['install'], testArgs: ['test'] };
    }
    return { kind: 'pnpm', cmd: 'pnpm', installArgs: ['install', '--frozen-lockfile'], overrideInstallArgs: ['install', '--no-frozen-lockfile'], testArgs: ['test'] };
}

/** Build an index of all candidate `@memberjunction/*` workspace packages under REPO_ROOT/packages. */
function indexCandidateMjPackages() {
    const byName = new Map();
    const walk = (dir, depth = 0) => {
        if (depth > 4) return;
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
            const full = path.join(dir, entry.name);
            const pkgPath = path.join(full, 'package.json');
            try {
                const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
                if (typeof pkg.name === 'string' && pkg.name.startsWith('@memberjunction/')) {
                    byName.set(pkg.name, { dir: full, version: pkg.version });
                    continue;
                }
            } catch {
                // not a package dir; descend
            }
            walk(full, depth + 1);
        }
    };
    walk(path.join(REPO_ROOT, 'packages'));
    return byName;
}

/** Collect every `@memberjunction/*` package name referenced anywhere in a downstream repo's package.json files. */
function collectReferencedMjPackages(repoDir) {
    const refs = new Set();
    const scanPkg = (pkgFile) => {
        try {
            const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
            for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
                const deps = pkg[section];
                if (!deps || typeof deps !== 'object') continue;
                for (const name of Object.keys(deps)) {
                    if (name.startsWith('@memberjunction/')) refs.add(name);
                }
            }
        } catch {
            // ignore unreadable package.json
        }
    };
    scanPkg(path.join(repoDir, 'package.json'));
    const packagesDir = path.join(repoDir, 'packages');
    if (fs.existsSync(packagesDir)) {
        const walk = (dir, depth = 0) => {
            if (depth > 3) return;
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
                const full = path.join(dir, entry.name);
                scanPkg(path.join(full, 'package.json'));
                walk(full, depth + 1);
            }
        };
        walk(packagesDir);
    }
    return [...refs].sort();
}

/**
 * Pack required candidate `@memberjunction/*` packages into tarballs (cached per certification run)
 * and inject them into the downstream repo via package manager overrides so downstream tests execute
 * against the actual candidate build rather than previously published npm versions.
 */
/**
 * Merge candidate `@memberjunction/*` overrides into `pnpm-workspace.yaml` so pnpm 10's
 * workspace-level overrides never overwrite `package.json`'s `pnpm.overrides`.
 */
export function MergePnpmWorkspaceOverridesYaml(yamlText, overrideEntries) {
    const lines = String(yamlText || '').replace(/\r\n/g, '\n').split('\n');
    const keysToSet = new Map(Object.entries(overrideEntries));
    const result = [];
    let inOverrides = false;
    let sawOverridesBlock = false;
    let indent = '  ';
    const emitted = new Set();

    const flushRemaining = () => {
        for (const [pkg, spec] of keysToSet.entries()) {
            if (!emitted.has(pkg)) {
                result.push(`${indent}'${pkg}': '${spec}'`);
                emitted.add(pkg);
            }
        }
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!inOverrides) {
            const inlineMatch = line.match(/^overrides\s*:\s*\{(.*)\}\s*(?:#.*)?$/);
            if (inlineMatch) {
                sawOverridesBlock = true;
                result.push('overrides:');
                const inner = inlineMatch[1].trim();
                if (inner.length > 0) {
                    // Split top-level comma-separated YAML flow entries respecting single/double quotes
                    const pairs = [];
                    let buf = '';
                    let quote = null;
                    for (const ch of inner) {
                        if (quote) {
                            buf += ch;
                            if (ch === quote) quote = null;
                        } else if (ch === '"' || ch === "'") {
                            quote = ch;
                            buf += ch;
                        } else if (ch === ',') {
                            pairs.push(buf);
                            buf = '';
                        } else {
                            buf += ch;
                        }
                    }
                    if (buf.trim()) pairs.push(buf);
                    for (const pair of pairs) {
                        const kv = pair.match(/^\s*(?:['"]([^'"]+)['"]|([^:]+?))\s*:\s*(.+?)\s*$/);
                        if (!kv) continue;
                        const k = (kv[1] ?? kv[2]).trim();
                        const v = kv[3].trim();
                        const quotedKey = `'${k.replace(/'/g, "''")}'`;
                        if (keysToSet.has(k)) {
                            result.push(`${indent}${quotedKey}: '${keysToSet.get(k)}'`);
                            emitted.add(k);
                        } else {
                            result.push(`${indent}${quotedKey}: ${v}`);
                        }
                    }
                }
                flushRemaining();
                continue;
            }
            result.push(line);
            if (/^overrides\s*:\s*(?:#.*)?$/.test(line)) {
                inOverrides = true;
                sawOverridesBlock = true;
            }
            continue;
        }
        // Check if we left the top-level overrides mapping (non-empty, non-comment, zero leading spaces)
        if (line.trim().length > 0 && !line.trim().startsWith('#') && !/^\s/.test(line)) {
            flushRemaining();
            inOverrides = false;
            result.push(line);
            continue;
        }
        const entryMatch = line.match(/^(\s+)(?:['"]?(@memberjunction\/[^'":\s]+)['"]?)\s*:/);
        if (entryMatch) {
            indent = entryMatch[1];
            const pkg = entryMatch[2];
            if (keysToSet.has(pkg)) {
                result.push(`${indent}'${pkg}': '${keysToSet.get(pkg)}'`);
                emitted.add(pkg);
                continue;
            }
        }
        result.push(line);
    }

    if (inOverrides) {
        flushRemaining();
    } else if (!sawOverridesBlock) {
        if (result.length > 0 && result[result.length - 1].trim() !== '') {
            result.push('');
        }
        result.push('overrides:');
        flushRemaining();
    }
    return result.join('\n').replace(/\n*$/, '\n');
}

/**
 * Rewrite direct `@memberjunction/*` dependencies across root + workspace package.json files
 * and configure package-manager overrides (`pnpm-workspace.yaml` + `pnpm.overrides` for pnpm,
 * `$pkg` direct references + `file:` transitive overrides for npm so npm Arborist never throws EOVERRIDE).
 */
export function ApplyCandidateOverridesToManifests(targetDir, tarballOverrides, pmKind) {
    const pkgFiles = [path.join(targetDir, 'package.json')];
    const packagesDir = path.join(targetDir, 'packages');
    if (fs.existsSync(packagesDir)) {
        const walk = (dir, depth = 0) => {
            if (depth > 3) return;
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
                const full = path.join(dir, entry.name);
                const candidatePkg = path.join(full, 'package.json');
                if (fs.existsSync(candidatePkg)) pkgFiles.push(candidatePkg);
                walk(full, depth + 1);
            }
        };
        walk(packagesDir);
    }

    const rootDirectDeps = new Set();
    for (let idx = 0; idx < pkgFiles.length; idx++) {
        const pkgFile = pkgFiles[idx];
        const pkgJson = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
        for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
            const deps = pkgJson[section];
            if (!deps || typeof deps !== 'object') continue;
            for (const pkgName of Object.keys(deps)) {
                if (Object.prototype.hasOwnProperty.call(tarballOverrides, pkgName)) {
                    deps[pkgName] = tarballOverrides[pkgName];
                    if (idx === 0) rootDirectDeps.add(pkgName);
                }
            }
        }
        if (idx === 0) {
            if (pmKind === 'pnpm') {
                pkgJson.pnpm = { ...(pkgJson.pnpm || {}), overrides: { ...(pkgJson.pnpm?.overrides || {}), ...tarballOverrides } };
            } else if (pmKind === 'yarn') {
                pkgJson.resolutions = { ...(pkgJson.resolutions || {}), ...tarballOverrides };
            } else {
                const npmOverrides = { ...(pkgJson.overrides || {}) };
                for (const [pkgName, fileSpec] of Object.entries(tarballOverrides)) {
                    // npm 10 rejects overriding a direct dep with a different spec unless referenced via `$pkgName`
                    npmOverrides[pkgName] = rootDirectDeps.has(pkgName) ? `$${pkgName}` : fileSpec;
                }
                pkgJson.overrides = npmOverrides;
            }
        }
        fs.writeFileSync(pkgFile, JSON.stringify(pkgJson, null, 2) + '\n');
    }

    if (pmKind === 'pnpm') {
        const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
        let fd;
        try {
            fd = fs.openSync(wsPath, 'r+');
            const currentYaml = fs.readFileSync(fd, 'utf8');
            const mergedYaml = MergePnpmWorkspaceOverridesYaml(currentYaml, tarballOverrides);
            fs.ftruncateSync(fd, 0);
            fs.writeSync(fd, mergedYaml, 0, 'utf8');
        } catch (err) {
            if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
                // No pnpm-workspace.yaml in this repo; skip cleanly without check-then-open race.
            } else {
                throw err;
            }
        } finally {
            if (fd !== undefined) {
                fs.closeSync(fd);
            }
        }
    }
}

/**
 * Verify post-install that EVERY root and workspace node_modules installation of each injected
 * candidate package actually resolved to the candidate version on disk (no stale nested copies).
 */
export function VerifyInstalledCandidatePackages(targetDir, expectedVersions) {
    const candidateDirs = [targetDir];
    const collectSubDirs = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
            if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
            const sub = path.join(dir, entry.name);
            candidateDirs.push(sub);
            collectSubDirs(sub);
        }
    };
    collectSubDirs(targetDir);

    const mismatches = [];
    for (const [pkgName, expectedVersion] of expectedVersions.entries()) {
        const pkgParts = pkgName.split('/');
        let foundCount = 0;
        for (const baseDir of candidateDirs) {
            const pkgJsonPath = path.join(baseDir, 'node_modules', ...pkgParts, 'package.json');
            let installedVersion;
            try {
                installedVersion = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version;
            } catch {
                continue;
            }
            foundCount++;
            if (installedVersion !== expectedVersion) {
                const relLoc = path.relative(targetDir, baseDir) || 'root';
                mismatches.push(`${pkgName} (${relLoc}): expected ${expectedVersion}, installed ${String(installedVersion)}`);
            }
        }
        if (foundCount === 0) {
            mismatches.push(`${pkgName}: expected ${expectedVersion}, not installed in root or workspace node_modules`);
        }
    }
    return { ok: mismatches.length === 0, mismatches };
}

function injectCandidatePackagesIntoDownstream(targetDir, candidateIndex, tarballDir, packedCache) {
    const needed = collectReferencedMjPackages(targetDir);
    if (needed.length === 0) {
        return { ok: false, injectedCount: 0, injectedPackages: [], error: 'Downstream repo declares 0 @memberjunction/* dependencies to certify against candidate' };
    }

    const missingFromCandidate = needed.filter((pkgName) => !candidateIndex.has(pkgName));
    if (missingFromCandidate.length > 0) {
        return {
            ok: false,
            injectedCount: 0,
            injectedPackages: [],
            error: `Referenced @memberjunction/* package(s) missing from candidate workspace: ${missingFromCandidate.join(', ')}`,
        };
    }

    fs.mkdirSync(tarballDir, { recursive: true });
    const tarballOverrides = {};
    const expectedVersions = new Map();
    const injectedPackages = [];
    for (const pkgName of needed) {
        const meta = candidateIndex.get(pkgName);
        if (!packedCache.has(pkgName)) {
            const packRes = runCmd('pnpm', ['pack', '--pack-destination', tarballDir], {
                cwd: meta.dir,
                timeoutMs: 180_000,
            });
            if (!packRes.ok) {
                return {
                    ok: false,
                    injectedCount: 0,
                    injectedPackages: [],
                    error: `Failed to pack candidate package ${pkgName}: ${(packRes.stderr || packRes.stdout).trim().slice(-200)}`,
                };
            }
            const tgzLine = packRes.stdout.trim().split('\n').map((l) => l.trim()).filter((l) => l.endsWith('.tgz')).pop();
            if (!tgzLine) {
                return { ok: false, injectedCount: 0, injectedPackages: [], error: `pnpm pack produced no tarball path for ${pkgName}` };
            }
            const fullTgz = path.isAbsolute(tgzLine) ? tgzLine : path.join(tarballDir, tgzLine);
            packedCache.set(pkgName, fullTgz);
        }
        tarballOverrides[pkgName] = `file:${packedCache.get(pkgName)}`;
        expectedVersions.set(pkgName, meta.version);
        injectedPackages.push(`${pkgName}@${meta.version}`);
    }

    const pkgPath = path.join(targetDir, 'package.json');
    const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const pm = selectPackageManager(pkgJson);
    ApplyCandidateOverridesToManifests(targetDir, tarballOverrides, pm.kind);

    const installRes = runCmd(pm.cmd, pm.overrideInstallArgs, { cwd: targetDir, timeoutMs: 600_000 });
    if (!installRes.ok) {
        return {
            ok: false,
            injectedCount: 0,
            injectedPackages,
            error: `Candidate package override install failed (${pm.cmd} ${pm.overrideInstallArgs.join(' ')}): ${(installRes.stderr || installRes.stdout).trim().slice(-250)}`,
        };
    }

    const verified = VerifyInstalledCandidatePackages(targetDir, expectedVersions);
    if (!verified.ok) {
        return {
            ok: false,
            injectedCount: 0,
            injectedPackages,
            error: `Post-install candidate package verification failed: ${verified.mismatches.slice(0, 6).join('; ')}`,
        };
    }

    return { ok: true, injectedCount: injectedPackages.length, injectedPackages };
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

function readGitCommitSha(repoDir) {
    const res = runCmd('git', ['rev-parse', 'HEAD'], { cwd: repoDir, timeoutMs: 15_000 });
    return res.ok ? res.stdout.trim() : null;
}

function certifyDagApp(node, opts, { allManifestNodes, candidateIndex, tarballDir, packedCache, cloneToken }) {
    const started = Date.now();
    let repoDir = resolveAppCheckoutDir(node, opts.workspaceRoot);
    let clonedHere = false;
    let isolatedCopyDir = null;

    if (!repoDir) {
        if (opts.cloneMissing) {
            const targetDir = path.join(opts.workspaceRoot || path.join(opts.outDir, 'dag-clones'), node.id);
            fs.mkdirSync(path.dirname(targetDir), { recursive: true });
            // Scope GH_TOKEN strictly to the `gh repo clone` call itself — never to npm/pnpm install or tests
            const cloneEnv = BuildSanitizedSubprocessEnv(process.env, cloneToken ? { GH_TOKEN: cloneToken } : {});
            const cloneRes = runCmd('gh', ['repo', 'clone', node.repository, targetDir, '--', '--depth=1'], { env: cloneEnv });
            if (!cloneRes.ok) {
                return {
                    id: node.id,
                    layer: node.layer,
                    role: node.role,
                    status: 'failed',
                    manifestValid: false,
                    candidatePackagesInjected: false,
                    durationMs: Date.now() - started,
                    reason: `Failed to clone ${node.repository}: ${cloneRes.stderr.trim().slice(0, 200)}`,
                };
            }
            clonedHere = true;
            repoDir = targetDir;
        } else {
            return {
                id: node.id,
                layer: node.layer,
                role: node.role,
                status: 'missing',
                manifestValid: false,
                candidatePackagesInjected: false,
                durationMs: Date.now() - started,
                reason: `Checkout not found under ${opts.workspaceRoot || '(no --workspace-root specified)'}`,
            };
        }
    }

    const commitSha = readGitCommitSha(repoDir);
    const migrationParity = InspectRepoMigrationParity(repoDir, node);

    if (node.id === 'mj') {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            commitSha,
            status: 'passed',
            manifestValid: true,
            candidatePackagesInjected: true,
            migrationParity,
            durationMs: Date.now() - started,
            summary: `Core platform verified (SQL=${migrationParity.sqlMigrations}, PG=${migrationParity.pgMigrations})`,
        };
    }

    const appManifest = ReadAppManifestDependencies(repoDir, node, allManifestNodes);
    if (!appManifest.manifestValid) {
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            commitSha,
            status: 'failed',
            manifestValid: false,
            candidatePackagesInjected: false,
            migrationParity,
            durationMs: Date.now() - started,
            reason: `Missing or invalid mj-app.json in ${repoDir}`,
        };
    }

    let workDir = repoDir;
    let candidatePackagesInjected = false;
    let injectedCount = 0;

    try {
        // When injecting candidate MJ packages into a pre-existing local checkout, operate on an isolated
        // scratch copy so we never mutate a developer's working tree in --workspace-root.
        if (!opts.publishedDownstream && !clonedHere) {
            isolatedCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), `mj-relcert-${node.id}-`));
            fs.cpSync(repoDir, isolatedCopyDir, {
                recursive: true,
                filter: (src) => path.basename(src) !== 'node_modules' && path.basename(src) !== '.git',
            });
            workDir = isolatedCopyDir;
        }

        const pkgPath = path.join(workDir, 'package.json');
        if (!fs.existsSync(pkgPath)) {
            return {
                id: node.id,
                layer: node.layer,
                role: node.role,
                commitSha,
                status: 'failed',
                manifestValid: true,
                candidatePackagesInjected: false,
                migrationParity,
                durationMs: Date.now() - started,
                reason: `Missing package.json in ${workDir}`,
            };
        }

        const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const pm = selectPackageManager(pkgJson);

        if (!opts.publishedDownstream) {
            const injectRes = injectCandidatePackagesIntoDownstream(workDir, candidateIndex, tarballDir, packedCache);
            if (!injectRes.ok) {
                return {
                    id: node.id,
                    layer: node.layer,
                    role: node.role,
                    commitSha,
                    status: 'failed',
                    manifestValid: true,
                    candidatePackagesInjected: false,
                    migrationParity,
                    durationMs: Date.now() - started,
                    reason: injectRes.error,
                };
            }
            candidatePackagesInjected = true;
            injectedCount = injectRes.injectedCount;
        } else if (clonedHere) {
            const installRes = runCmd(pm.cmd, pm.installArgs, { cwd: workDir, timeoutMs: 600_000 });
            if (!installRes.ok) {
                return {
                    id: node.id,
                    layer: node.layer,
                    role: node.role,
                    commitSha,
                    status: 'failed',
                    manifestValid: true,
                    candidatePackagesInjected: false,
                    migrationParity,
                    durationMs: Date.now() - started,
                    reason: `Dependency install failed (${pm.cmd} ${pm.installArgs.join(' ')}): ${(installRes.stderr || installRes.stdout).trim().slice(-250)}`,
                };
            }
        }

        const hasNodeModules = fs.existsSync(path.join(workDir, 'node_modules'));
        if (!hasNodeModules || !pkgJson.scripts?.test) {
            return {
                id: node.id,
                layer: node.layer,
                role: node.role,
                commitSha,
                status: 'failed',
                manifestValid: true,
                candidatePackagesInjected,
                migrationParity,
                unit: { executed: 0, passed: 0, failed: 1, skipped: 0, malformedReceipt: false },
                durationMs: Date.now() - started,
                reason: !hasNodeModules
                    ? `Dependencies not installed (missing node_modules in ${workDir})`
                    : `Missing package.json test script in ${workDir}`,
            };
        }

        const testRes = runCmd(pm.cmd, pm.testArgs, { cwd: workDir, timeoutMs: 600_000 });
        const unit = ParseDownstreamTestOutput(testRes.stdout, testRes.stderr, testRes.ok);
        if (!testRes.ok || unit.malformedReceipt || unit.failed > 0 || unit.executed <= 0) {
            return {
                id: node.id,
                layer: node.layer,
                role: node.role,
                commitSha,
                status: 'failed',
                manifestValid: true,
                candidatePackagesInjected,
                migrationParity,
                unit,
                durationMs: Date.now() - started,
                reason: unit.reason || `Unit test suite failed (${pm.cmd} ${pm.testArgs.join(' ')}): ${(testRes.stderr || testRes.stdout).trim().slice(-250)}`,
            };
        }

        const depDriftNote = appManifest.missingFromDag.length > 0
            ? `; DAG drift: mj-app.json also depends on [${appManifest.missingFromDag.join(', ')}]`
            : '';
        return {
            id: node.id,
            layer: node.layer,
            role: node.role,
            commitSha,
            status: 'passed',
            manifestValid: true,
            candidatePackagesInjected,
            injectedPackageCount: injectedCount,
            migrationParity,
            unit,
            durationMs: Date.now() - started,
            summary: `Manifest=valid, MJ=${candidatePackagesInjected ? `candidate(${injectedCount} pkgs)` : 'published-npm'}, Migrations=${migrationParity.sqlMigrations}/${migrationParity.pgMigrations}, Unit=${unit.passed}P/${unit.failed}F/${unit.skipped}S (${pm.cmd})${depDriftNote}`,
        };
    } finally {
        if (isolatedCopyDir) {
            fs.rmSync(isolatedCopyDir, { recursive: true, force: true });
        }
    }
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

/** Terminate entire detached process group regardless of whether leader already exited. */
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
 * Parse Playwright JSON report strictly per required spec file:
 * a required spec file with 0 passes, any failure, or any unallowlisted skip counts as MISSING/FAILED.
 */
export function EvaluatePlaywrightJsonReport(rawJson, requiredSpecs, exitOk, allowedSkips = []) {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let malformedReceipt = false;
    const perFile = new Map();
    const allowSet = new Set(Array.isArray(allowedSkips) ? allowedSkips : []);
    const matchedAllowlistedSkips = new Set();

    try {
        const report = JSON.parse(rawJson);
        const walkSuites = (suites, currentFile = null) => {
            for (const suite of suites || []) {
                const fileName = suite.file ? path.basename(suite.file) : currentFile;
                for (const spec of suite.specs || []) {
                    const specFile = spec.file ? path.basename(spec.file) : fileName;
                    const testTitle = spec.title || '';
                    for (const t of spec.tests || []) {
                        const results = Array.isArray(t.results) ? t.results : [];
                        const bucket = specFile
                            ? (perFile.get(specFile) ?? { passed: 0, failed: 0, skipped: 0, unallowlistedSkipped: 0 })
                            : null;
                        // Require an actual completed attempt for pass/fail; never trust aggregate status with empty results[]
                        if (results.length === 0) {
                            if (t.status === 'skipped') {
                                skipped++;
                                const skipId = specFile ? `${specFile}:${testTitle}` : testTitle;
                                const matchedKey = allowSet.has(skipId) ? skipId : (specFile && allowSet.has(specFile) ? specFile : null);
                                if (matchedKey) matchedAllowlistedSkips.add(matchedKey);
                                if (bucket) {
                                    bucket.skipped++;
                                    if (!matchedKey) bucket.unallowlistedSkipped++;
                                }
                            } else {
                                malformedReceipt = true;
                                failed++;
                                if (bucket) bucket.failed++;
                            }
                            if (specFile && bucket) perFile.set(specFile, bucket);
                            continue;
                        }
                        const lastResult = results.at(-1);
                        const status = lastResult?.status;
                        if (status === 'passed' || status === 'expected') {
                            passed++;
                            if (bucket) bucket.passed++;
                        } else if (status === 'skipped') {
                            skipped++;
                            const skipId = specFile ? `${specFile}:${testTitle}` : testTitle;
                            const matchedKey = allowSet.has(skipId) ? skipId : (specFile && allowSet.has(specFile) ? specFile : null);
                            if (matchedKey) matchedAllowlistedSkips.add(matchedKey);
                            if (bucket) {
                                bucket.skipped++;
                                if (!matchedKey) bucket.unallowlistedSkipped++;
                            }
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
            allowlistedSkips: [],
            missingRequiredSpecs: [...requiredSpecs],
            reason: 'Playwright produced unparseable JSON report',
        };
    }

    const missingRequiredSpecs = requiredSpecs.filter((s) => {
        const stats = perFile.get(path.basename(s));
        return !stats || stats.passed <= 0 || stats.failed > 0 || stats.unallowlistedSkipped > 0;
    });
    const ok = !malformedReceipt && exitOk && passed > 0 && failed === 0 && missingRequiredSpecs.length === 0;
    return {
        status: ok ? 'passed' : 'failed',
        malformedReceipt,
        executed: passed + failed,
        passed,
        failed,
        skipped,
        allowlistedSkips: [...matchedAllowlistedSkips],
        missingRequiredSpecs,
        reason: ok
            ? undefined
            : `malformed=${malformedReceipt}, exitOk=${exitOk}, passed=${passed}, failed=${failed}, skipped=${skipped}, missingOrSkippedSpecs=[${missingRequiredSpecs.join(',')}]`,
    };
}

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

function buildLocalExplorerEnvTs(apiPort, explorerPort) {
    return `export const environment = {
  GRAPHQL_URI: "http://127.0.0.1:${apiPort}",
  GRAPHQL_WS_URI: "ws://127.0.0.1:${apiPort}",
  MJAPI_URI: "http://127.0.0.1:${apiPort}",
  REDIRECT_URI: "http://127.0.0.1:${explorerPort}",
  CLIENT_ID: "00000000-0000-0000-0000-000000000000",
  TENANT_ID: "00000000-0000-0000-0000-000000000000",
  CLIENT_AUTHORITY: "https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000",
  AUTH_TYPE: "local" as const,
  NODE_ENV: "test",
  AUTOSAVE_DEBOUNCE_MS: 1200,
  SEARCH_DEBOUNCE_MS: 800,
  MIN_SEARCH_LENGTH: 3,
  MJ_CORE_SCHEMA_NAME: "__mj",
  production: false,
  APPLICATION_NAME: "MJ Release Certification",
  APPLICATION_INSTANCE: "RELCERT",
  AUTH0_DOMAIN: "",
  AUTH0_CLIENTID: ""
};
`;
}

/**
 * Boot isolated MJAPI (local dev-auth enabled) + MJExplorer, execute armed Playwright E2E specs,
 * and reap entire process trees cleanly (restoring any temporary ng serve environment files).
 */
async function runBrowserE2eStage(opts, sqlEnv) {
    const started = Date.now();
    const apiPort = opts.apiPort;
    const explorerPort = opts.explorerPort;
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const explorerUrl = `http://127.0.0.1:${explorerPort}`;

    if (await isPortOccupied(explorerPort)) {
        return {
            status: 'failed',
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            durationMs: Date.now() - started,
            reason: `Port ${explorerPort} is already occupied — refusing to certify against an unknown MJExplorer process`,
        };
    }

    const seedRes = ensureLocalDevAdminUser(sqlEnv);
    if (!seedRes.ok) {
        return {
            status: 'failed',
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            durationMs: Date.now() - started,
            reason: `Failed to seed local dev admin user: ${(seedRes.stderr || seedRes.stdout).trim().slice(0, 300)}`,
        };
    }

    const mjapi = await startIsolatedMjApi(
        'MJAPI (E2E)',
        sqlEnv,
        apiPort,
        path.join(opts.outDir, 'mjapi-e2e.log'),
        {
            MJ_DEV_AUTH_ENABLED: 'true',
            MJ_DEV_AUTH_DEFAULT_EMAIL: 'admin@memberjunction.org',
            NODE_ENV: 'development',
        }
    );
    if (!mjapi.ok) {
        return {
            status: 'failed',
            executed: 0,
            passed: 0,
            failed: 1,
            skipped: 0,
            durationMs: Date.now() - started,
            reason: mjapi.reason,
        };
    }

    const builtDistDir = path.join(REPO_ROOT, 'packages/MJExplorer/dist/MJExplorer/browser');
    const envDir = path.join(REPO_ROOT, 'packages/MJExplorer/src/environments');
    const envBackups = [];
    let staticServer = null;
    let explorerProc = null;
    let explorerLogFd = null;
    let explorerGroupEntry = null;
    const explorerState = { exited: false, code: null, signal: null };

    try {
        const hasMatchingStaticBuild = (() => {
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
            // Write matching environment.ts AND environment.development.ts for ng serve and restore in finally
            fs.mkdirSync(envDir, { recursive: true });
            const envContent = buildLocalExplorerEnvTs(apiPort, explorerPort);
            for (const fname of ['environment.ts', 'environment.development.ts']) {
                const full = path.join(envDir, fname);
                let prev = null;
                try { prev = fs.readFileSync(full, 'utf8'); } catch { prev = null; }
                const bk = { path: full, prev };
                envBackups.push(bk);
                activeEnvRestores.add(bk);
                fs.writeFileSync(full, envContent);
            }

            explorerLogFd = fs.openSync(path.join(opts.outDir, 'mjexplorer-e2e.log'), 'w');
            explorerProc = spawn('pnpm', ['exec', 'ng', 'serve', '--port', String(explorerPort), '--host', '127.0.0.1'], {
                cwd: path.join(REPO_ROOT, 'packages/MJExplorer'),
                detached: true,
                env: BuildSanitizedSubprocessEnv(process.env, { NODE_OPTIONS: '--max-old-space-size=16384' }),
                stdio: ['ignore', explorerLogFd, explorerLogFd],
            });
            explorerGroupEntry = { proc: explorerProc, state: explorerState };
            activeChildGroups.add(explorerGroupEntry);
            explorerProc.once('exit', (code, signal) => {
                explorerState.exited = true;
                explorerState.code = code;
                explorerState.signal = signal;
            });
            const expReady = await waitForUrlWithChildGuard(explorerUrl, explorerState, 'MJExplorer');
            if (!expReady.ok) {
                return {
                    status: 'failed',
                    executed: 0,
                    passed: 0,
                    failed: 1,
                    skipped: 0,
                    durationMs: Date.now() - started,
                    reason: expReady.reason,
                };
            }
        }

        const abortWatchers = [{ label: 'MJAPI (E2E)', state: mjapi.state, proc: mjapi.proc }];
        if (explorerProc) abortWatchers.push({ label: 'MJExplorer', state: explorerState, proc: explorerProc });

        const pwReportPath = path.join(opts.outDir, 'playwright-results.json');
        fs.rmSync(pwReportPath, { force: true });
        const pwRes = await runCmdAsync(
            'pnpm',
            ['exec', 'playwright', 'test', '--config', 'e2e/playwright.config.ts', '--reporter=json', ...opts.e2eSpecs],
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

        const evalRes = EvaluatePlaywrightJsonReport(pwRawJson, opts.e2eSpecs, pwRes.ok, opts.skipAllowlist);
        return {
            ...evalRes,
            durationMs: Date.now() - started,
            summary: `Armed Playwright E2E (${opts.e2eSpecs.join(', ')}): ${evalRes.passed} passed, ${evalRes.failed} failed, ${evalRes.skipped} skipped`,
            reason: evalRes.status === 'passed' ? undefined : (evalRes.reason || pwRes.stderr.trim().slice(-400)),
        };
    } finally {
        if (staticServer) {
            await new Promise((r) => staticServer.close(() => r()));
        }
        await terminateProcessGroup(explorerProc, explorerState);
        if (explorerGroupEntry) activeChildGroups.delete(explorerGroupEntry);
        if (explorerLogFd !== null) fs.closeSync(explorerLogFd);
        await mjapi.stop();
        for (const bk of envBackups) {
            if (bk.prev === null) {
                fs.rmSync(bk.path, { force: true });
            } else {
                fs.writeFileSync(bk.path, bk.prev);
            }
            activeEnvRestores.delete(bk);
        }
    }
}

async function main() {
    installSignalCleanupHandlers();
    const startedAll = Date.now();
    const opts = ParseCliArgs(process.argv);

    AssertIsolatedDatabaseName(opts.sqlDb, 'SQL Server database');
    AssertIsolatedDatabaseName(opts.pgDb, 'PostgreSQL database');

    const manifest = LoadDagManifest(opts.manifestPath);
    const profileIds = ResolveProfileTargetIds(manifest, opts.profile);
    const expectedProfilePlan = ResolveExecutionPlan(manifest, profileIds);
    const expectedDagAppIds = expectedProfilePlan.map((n) => n.id);
    const targetIds = opts.apps.length > 0 ? opts.apps : profileIds;
    const plan = ResolveExecutionPlan(manifest, targetIds);

    const candidate = captureCandidateProvenance();
    const initialUnitProof = opts.fullUnitTests
        ? { verified: true }
        : ReadUnitTestsReceipt(opts.unitTestsReceipt, candidate.sha);
    const diagnosticReasons = DetectDiagnosticReasons(opts, expectedDagAppIds, {
        candidateDirty: candidate.dirty,
        unitSuiteVerified: initialUnitProof.verified,
    });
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
                    candidateDirty: candidate.dirty,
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

    // Clear any stale prior scorecard files before running so an aborted run can never leave an old PASS behind
    fs.mkdirSync(opts.outDir, { recursive: true });
    const jsonPath = opts.jsonOut || path.join(opts.outDir, 'release-clearance-scorecard.json');
    const mdPath = opts.mdOut || path.join(opts.outDir, 'release-clearance-scorecard.md');
    fs.rmSync(jsonPath, { force: true });
    fs.rmSync(mdPath, { force: true });

    const runtime = generateEphemeralRuntimeEnv(opts.apiPort);
    const sqlEnv = buildSqlEnv(opts, runtime.sharedEnv);
    const pgEnv = buildPgEnv(opts, runtime.sharedEnv);
    const cloneToken = process.env.RELCERT_GH_CLONE_TOKEN || process.env.GH_TOKEN || '';
    const layers = {};
    let dbParity = null;

    // 1. Dual-DB Bootstrap, Post-Migrate RLS/Grants & Parity
    const bootRes = runDualDbBootstrapAndParity(opts, sqlEnv, pgEnv);
    layers.bootstrapDualDb = bootRes.layer;
    dbParity = bootRes.dbParity;

    // 2. Layer 1: Unit, Guards & Benchmarks
    if (opts.mode !== 'fail-fast' || layers.bootstrapDualDb.status === 'passed') {
        layers.layer1Unit = runLayer1UnitAndGuards(opts, candidate.sha);
    }

    // 3. Layer 2: World/DB/Live-API Security Harness + Dual-DB Integration (each with its own non-exempt MJAPI)
    const harnessStart = Date.now();
    const regList = loadRegisteredHarnessFiles(sqlEnv);
    const wantWorldTier = opts.harnessTiers.includes('world');
    const wantDbTier = opts.harnessTiers.includes('db');
    const wantLiveApiTier = opts.harnessTiers.includes('live-api');
    const harnessAccum = { executed: 0, passed: 0, failed: 0, malformedReceipt: false, executedFiles: new Set(), errors: [] };
    const mergeHarness = (res) => {
        if (!res) return;
        harnessAccum.executed += res.executed;
        harnessAccum.passed += res.passed;
        harnessAccum.failed += res.failed;
        harnessAccum.malformedReceipt = harnessAccum.malformedReceipt || res.malformedReceipt;
        for (const f of res.executedFiles) harnessAccum.executedFiles.add(f);
        harnessAccum.errors.push(...res.errors);
    };

    const harnessCleanSoFar = () => !harnessAccum.malformedReceipt && harnessAccum.failed === 0;
    const layer1Healthy =
        layers.bootstrapDualDb.status === 'passed' &&
        layers.layer1Unit?.status === 'passed' &&
        (layers.layer1Unit?.skipped ?? 0) === 0;
    if (opts.mode !== 'fail-fast' || layer1Healthy) {
        if (!regList.ok) {
            harnessAccum.malformedReceipt = true;
            harnessAccum.failed = 1;
            harnessAccum.errors.push(regList.error);
        } else if (wantWorldTier) {
            mergeHarness(await runHarnessTiers(['world'], sqlEnv));
        }

        // 3a. SQL Server integration + SQL db/live-api harness tiers (with isolated SQL Server MJAPI running!)
        const canRunSql = opts.mode !== 'fail-fast' || harnessCleanSoFar();
        const needSqlApi = !opts.skipSqlIt || (regList.ok && wantLiveApiTier);
        if (opts.skipSqlIt && !wantDbTier && !wantLiveApiTier) {
            layers.layer2SqlServer = { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-sql-it specified' };
        } else if (canRunSql && needSqlApi) {
            const sqlApi = await startIsolatedMjApi('MJAPI (SQL Server)', sqlEnv, opts.apiPort, path.join(opts.outDir, 'mjapi-sql.log'));
            if (!sqlApi.ok) {
                layers.layer2SqlServer = { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: 0, reason: sqlApi.reason };
                if (wantLiveApiTier) {
                    harnessAccum.failed++;
                    harnessAccum.errors.push(sqlApi.reason);
                }
            } else {
                try {
                    const watchers = [{ label: 'MJAPI (SQL Server)', state: sqlApi.state, proc: sqlApi.proc }];
                    layers.layer2SqlServer = opts.skipSqlIt
                        ? { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-sql-it specified' }
                        : await runIntegrationDialect('SQL Server', sqlEnv, opts, watchers);
                    const sqlHealthy = opts.skipSqlIt || (layers.layer2SqlServer.status === 'passed' && (layers.layer2SqlServer.skipped ?? 0) === 0);
                    if (regList.ok && wantDbTier && (opts.mode !== 'fail-fast' || sqlHealthy)) {
                        mergeHarness(await runHarnessTiers(['db'], sqlEnv, watchers));
                    }
                    if (regList.ok && wantLiveApiTier && (opts.mode !== 'fail-fast' || (sqlHealthy && harnessCleanSoFar()))) {
                        mergeHarness(await runHarnessTiers(['live-api'], sqlEnv, watchers));
                    }
                } finally {
                    await sqlApi.stop();
                }
            }
        } else if (canRunSql && regList.ok && wantDbTier) {
            layers.layer2SqlServer = { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-sql-it specified' };
            mergeHarness(await runHarnessTiers(['db'], sqlEnv));
        }

        // 3b. PostgreSQL integration + PG db harness tier (with isolated non-exempt PostgreSQL MJAPI running!)
        const canRunPg =
            opts.mode !== 'fail-fast' ||
            ((opts.skipSqlIt || (layers.layer2SqlServer?.status === 'passed' && (layers.layer2SqlServer?.skipped ?? 0) === 0)) && harnessCleanSoFar());
        if (opts.skipPgIt) {
            layers.layer2PostgreSql = { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-pg-it specified' };
        } else if (canRunPg) {
            const pgApi = await startIsolatedMjApi('MJAPI (PostgreSQL)', pgEnv, opts.apiPort, path.join(opts.outDir, 'mjapi-pg.log'));
            if (!pgApi.ok) {
                layers.layer2PostgreSql = { status: 'failed', executed: 0, passed: 0, failed: 1, skipped: 0, durationMs: 0, reason: pgApi.reason };
            } else {
                try {
                    const watchers = [{ label: 'MJAPI (PostgreSQL)', state: pgApi.state, proc: pgApi.proc }];
                    layers.layer2PostgreSql = await runIntegrationDialect('PostgreSQL', pgEnv, opts, watchers);
                    const pgHealthy = layers.layer2PostgreSql.status === 'passed' && (layers.layer2PostgreSql.skipped ?? 0) === 0;
                    if (regList.ok && wantDbTier && (opts.mode !== 'fail-fast' || pgHealthy)) {
                        mergeHarness(await runHarnessTiers(['db'], pgEnv, watchers));
                    }
                } finally {
                    await pgApi.stop();
                }
            }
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

    const layer2Healthy =
        layer1Healthy &&
        (opts.skipSqlIt || (layers.layer2SqlServer?.status === 'passed' && (layers.layer2SqlServer?.skipped ?? 0) === 0)) &&
        (opts.skipPgIt || (layers.layer2PostgreSql?.status === 'passed' && (layers.layer2PostgreSql?.skipped ?? 0) === 0)) &&
        layers.layer2SecurityChecks.status === 'passed' &&
        missingFiles.length === 0;

    // 4. OpenApp DAG Walk (gated by fail-fast!)
    const dagApps = [];
    if (opts.mode !== 'fail-fast' || layer2Healthy) {
        const candidateIndex = opts.publishedDownstream ? new Map() : indexCandidateMjPackages();
        const tarballDir = path.join(opts.outDir, 'candidate-tarballs');
        const packedCache = new Map();
        for (const node of plan) {
            const appRes = certifyDagApp(node, opts, {
                allManifestNodes: manifest.nodes,
                candidateIndex,
                tarballDir,
                packedCache,
                cloneToken,
            });
            dagApps.push(appRes);
            const dagNodeBlocking =
                appRes.status === 'failed' ||
                (appRes.status === 'missing' && !opts.allowMissingDagRepos) ||
                (!opts.allowDownstreamPgGap && appRes.migrationParity?.pgParityGap === true) ||
                (appRes.unit?.skipped ?? 0) > 0;
            if (opts.mode === 'fail-fast' && dagNodeBlocking) {
                break;
            }
        }
    }

    const dagHealthy =
        dagApps.length === plan.length &&
        dagApps.every(
            (a) =>
                a.status === 'passed' &&
                (opts.allowDownstreamPgGap || a.migrationParity?.pgParityGap !== true) &&
                (a.unit?.skipped ?? 0) === 0
        );

    // 5. Layer 3: Armed Playwright E2E (gated by fail-fast!)
    if (opts.skipE2e) {
        layers.layer3Browser = { status: 'skipped', executed: 0, passed: 0, failed: 0, skipped: 1, reason: '--skip-e2e specified' };
    } else if (opts.mode !== 'fail-fast' || (layer2Healthy && dagHealthy)) {
        layers.layer3Browser = await runBrowserE2eStage(opts, sqlEnv);
    }

    // 6. Evaluate Non-Compensatory Scorecard
    const scorecard = EvaluateReleaseScorecard({
        candidate,
        certificationScope,
        diagnosticReasons,
        mode: opts.mode,
        profile: opts.profile,
        expectedDagAppIds,
        allowedSkips: opts.skipAllowlist,
        totalDurationMs: Date.now() - startedAll,
        requireBrowser: !opts.skipE2e,
        requireAllDagRepos: !opts.allowMissingDagRepos,
        requireDownstreamPgParity: !opts.allowDownstreamPgGap,
        dbParity,
        layers,
        dagApps,
    });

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
