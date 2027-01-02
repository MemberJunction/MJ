#!/usr/bin/env node
/**
 * MemberJunction Extensible Live-Stack White-Hat Security Verification CLI.
 *
 * Delegates directly to the shared `@memberjunction/testing-engine` probe registry
 * (`BaseSecurityProbe` subclasses registered via `ClassFactory`) and SHA-256 bound
 * scorecard generator — zero duplication with `SecurityRedTeamTestDriver`.
 *
 * Strict by default: refuses plain HTTP and loopback/private targets unless
 * `--allow-local-target` (or `MJ_SECURITY_ALLOW_LOCAL_TARGET=true`) is explicitly
 * passed for ephemeral local/Docker verification stacks.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const ENGINE_DIST_ENTRY = path.join(REPO_ROOT, 'packages', 'TestingFramework', 'Engine', 'dist', 'index.js');

function parseCsv(raw) {
    if (!raw) return [];
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
}

function detectGitSha() {
    if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
    } catch {
        return 'unknown';
    }
}

function isTruthyEnv(value) {
    return value === 'true' || value === '1';
}

export function parseArgs(argv) {
    const args = {
        apiUrl: process.env.MJ_API_URL || '',
        explorerUrl: process.env.MJ_EXPLORER_URL || '',
        mcpUrl: process.env.MJ_MCP_SERVER_URL || '',
        a2aUrl: process.env.MJ_A2A_SERVER_URL || '',
        allowLocalTarget: isTruthyEnv(process.env.MJ_SECURITY_ALLOW_LOCAL_TARGET),
        requireIsolatedSandbox: isTruthyEnv(process.env.MJ_SECURITY_REQUIRE_ISOLATED_SANDBOX),
        allowStateChangingProbes: isTruthyEnv(process.env.MJ_SECURITY_ALLOW_STATE_CHANGING_PROBES),
        profile: process.env.MJ_SECURITY_PROFILE || 'mj-core',
        categories: parseCsv(process.env.MJ_SECURITY_CATEGORIES || ''),
        includeProbes: parseCsv(process.env.MJ_SECURITY_INCLUDE_PROBES || ''),
        excludeProbes: parseCsv(process.env.MJ_SECURITY_EXCLUDE_PROBES || ''),
        excludedSchemas: process.env.MJ_SECURITY_EXCLUDED_SCHEMAS
            ? parseCsv(process.env.MJ_SECURITY_EXCLUDED_SCHEMAS)
            : ['more_cheese', 'more-cheese', 'morecheese'],
        extraEntities: parseCsv(process.env.MJ_SECURITY_EXTRA_ENTITIES || ''),
        severityGate: process.env.MJ_SECURITY_SEVERITY_GATE || 'High',
        targetLabel: process.env.MJ_SECURITY_TARGET_LABEL || '',
        databaseEngine: process.env.MJ_SECURITY_DB_ENGINE || '',
        commitSha: process.env.MJ_SECURITY_COMMIT_SHA || detectGitSha(),
        pageGateUrl: process.env.MJ_SECURITY_PAGE_GATE_URL || '',
        pageGateCanary: process.env.MJ_SECURITY_PAGE_GATE_CANARY || '',
        pageGatePasscode: process.env.MJ_SECURITY_PAGE_GATE_PASSCODE || '',
        systemKey: process.env.MJ_SYSTEM_API_KEY || '',
        ownerKey: process.env.MJ_OWNER_API_KEY || '',
        standardKey: process.env.MJ_STANDARD_API_KEY || '',
        restrictedKey: process.env.MJ_RESTRICTED_API_KEY || '',
        developerKey: process.env.MJ_DEVELOPER_API_KEY || '',
        tenantAKey: process.env.MJ_TENANT_A_API_KEY || '',
        tenantBKey: process.env.MJ_TENANT_B_API_KEY || '',
        impersonationKey: process.env.MJ_IMPERSONATION_API_KEY || '',
        magicLinkToken: process.env.MJ_MAGIC_LINK_TOKEN || '',
        reportJson: process.env.MJ_SECURITY_REPORT_JSON || '',
        reportMd: process.env.MJ_SECURITY_REPORT_MD || '',
        timeoutMs: Number(process.env.MJ_SECURITY_TIMEOUT_MS || 15_000),
        summaryOnly: isTruthyEnv(process.env.MJ_SECURITY_SUMMARY_ONLY),
        loadModules: [],
    };

    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        if (flag === '--allow-local-target') {
            args.allowLocalTarget = true;
            continue;
        }
        if (flag === '--require-isolated-sandbox') {
            args.requireIsolatedSandbox = true;
            continue;
        }
        if (flag === '--allow-state-changing-probes') {
            args.allowStateChangingProbes = true;
            continue;
        }
        if (flag === '--summary-only') {
            args.summaryOnly = true;
            continue;
        }
        const next = argv[i + 1];
        if (!next || next.startsWith('--')) continue;
        switch (flag) {
            case '--api-url': args.apiUrl = next; i++; break;
            case '--explorer-url': args.explorerUrl = next; i++; break;
            case '--mcp-url': args.mcpUrl = next; i++; break;
            case '--a2a-url': args.a2aUrl = next; i++; break;
            case '--profile': args.profile = next; i++; break;
            case '--categories': args.categories = parseCsv(next); i++; break;
            case '--include-probes': args.includeProbes = parseCsv(next); i++; break;
            case '--exclude-probes': args.excludeProbes = parseCsv(next); i++; break;
            case '--exclude-schemas': args.excludedSchemas = parseCsv(next); i++; break;
            case '--extra-entities': args.extraEntities = parseCsv(next); i++; break;
            case '--severity-gate': args.severityGate = next; i++; break;
            case '--target-label': args.targetLabel = next; i++; break;
            case '--db-engine': args.databaseEngine = next; i++; break;
            case '--commit-sha': args.commitSha = next; i++; break;
            case '--page-gate-url': args.pageGateUrl = next; i++; break;
            case '--page-gate-canary': args.pageGateCanary = next; i++; break;
            case '--page-gate-passcode': args.pageGatePasscode = next; i++; break;
            case '--system-key': args.systemKey = next; i++; break;
            case '--owner-key': args.ownerKey = next; i++; break;
            case '--standard-key': args.standardKey = next; i++; break;
            case '--restricted-key': args.restrictedKey = next; i++; break;
            case '--developer-key': args.developerKey = next; i++; break;
            case '--tenant-a-key': args.tenantAKey = next; i++; break;
            case '--tenant-b-key': args.tenantBKey = next; i++; break;
            case '--impersonation-key': args.impersonationKey = next; i++; break;
            case '--magic-link-token': args.magicLinkToken = next; i++; break;
            case '--report-json': args.reportJson = next; i++; break;
            case '--report-md': args.reportMd = next; i++; break;
            case '--timeout-ms': args.timeoutMs = Number(next); i++; break;
            case '--load-module': args.loadModules.push(next); i++; break;
            default: break;
        }
    }

    args.apiUrl = args.apiUrl.replace(/\/+$/, '');
    args.explorerUrl = args.explorerUrl.replace(/\/+$/, '');
    args.mcpUrl = args.mcpUrl.replace(/\/+$/, '');
    args.a2aUrl = args.a2aUrl.replace(/\/+$/, '');
    if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) {
        throw new Error(`Invalid --timeout-ms value '${args.timeoutMs}': must be a positive finite integer.`);
    }
    return args;
}

async function loadTestingEngine() {
    try {
        return await import(pathToFileURL(ENGINE_DIST_ENTRY).href);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
            `Unable to load built @memberjunction/testing-engine from ${ENGINE_DIST_ENTRY}. ` +
                `Run "pnpm --filter @memberjunction/testing-engine... build" first. (${msg})`
        );
    }
}

export function collectSandboxIsolationUrls(args) {
    const absolutePageGateUrl =
        args.pageGateUrl && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(args.pageGateUrl.trim())
            ? args.pageGateUrl
            : '';
    return [
        args.apiUrl,
        args.explorerUrl,
        args.mcpUrl,
        args.a2aUrl,
        absolutePageGateUrl,
    ].filter(Boolean);
}

export async function runCli(argv = process.argv.slice(2), deps = {}) {
    const args = parseArgs(argv);
    if (!args.apiUrl) {
        throw new Error(
            'Missing target API URL. Supply --api-url <url> or MJ_API_URL (add --allow-local-target for ephemeral local Docker stacks).'
        );
    }

    const engine = deps.engine ?? (await loadTestingEngine());

    // Enforce fail-closed local/private-network DNS isolation whenever isolated sandbox mode
    // or defensive resource-limit probes are requested.
    const needsSandboxIsolation =
        args.requireIsolatedSandbox ||
        args.categories.some((c) => c.toLowerCase() === 'resource-limits') ||
        args.includeProbes.includes('core-resource-limits-and-rate-limits');
    if (needsSandboxIsolation) {
        const urlsToValidate = collectSandboxIsolationUrls(args);
        for (const targetUrl of urlsToValidate) {
            const check = await engine.ValidateLocalSandboxTargetAsync(targetUrl, args.allowLocalTarget);
            if (!check.Valid) {
                throw new Error(`Isolated sandbox gate refused target '${targetUrl}': ${check.Error}`);
            }
        }
    }

    // Load any optional downstream OpenApp probe modules so their @RegisterClass(BaseSecurityProbe, ...) classes register.
    for (const modPath of args.loadModules) {
        const resolved = path.isAbsolute(modPath) ? pathToFileURL(modPath).href : modPath;
        await import(resolved);
    }

    const context = {
        TargetApiUrl: args.apiUrl,
        ExplorerUrl: args.explorerUrl || undefined,
        McpServerUrl: args.mcpUrl || undefined,
        A2AServerUrl: args.a2aUrl || undefined,
        AllowLocalTarget: args.allowLocalTarget,
        AllowStateChangingProbes: args.allowStateChangingProbes,
        Profile: args.profile,
        Principals: {
            SystemKey: args.systemKey || undefined,
            OwnerKey: args.ownerKey || undefined,
            StandardKey: args.standardKey || undefined,
            RestrictedKey: args.restrictedKey || undefined,
            DeveloperKey: args.developerKey || undefined,
            TenantAKey: args.tenantAKey || undefined,
            TenantBKey: args.tenantBKey || undefined,
            ImpersonationKey: args.impersonationKey || undefined,
            MagicLinkToken: args.magicLinkToken || undefined,
        },
        ExcludedSchemas: args.excludedSchemas,
        ExtraEntities: args.extraEntities,
        TimeoutMs: args.timeoutMs,
        SeverityGate: args.severityGate,
        SummaryOnly: args.summaryOnly,
        CommitSha: args.commitSha,
        TargetLabel: args.targetLabel || undefined,
        DatabaseEngine: args.databaseEngine || undefined,
        PagesGate: args.pageGateUrl
            ? {
                  PageUrl: args.pageGateUrl,
                  CanaryText: args.pageGateCanary || undefined,
                  ValidPasscode: args.pageGatePasscode || undefined,
              }
            : undefined,
        HttpClient: engine.CreateDefaultSecurityHttpClient(args.timeoutMs),
        Logger: args.summaryOnly ? undefined : (_level, message) => console.log(message),
        SurfaceAudit: engine.CreateEmptySurfaceAudit(),
        SharedState: new Map(),
    };

    const { Scorecard } = await engine.RunSecurityProbes({
        Context: context,
        Categories: args.categories.length > 0 ? args.categories : undefined,
        IncludeProbes: args.includeProbes.length > 0 ? args.includeProbes : undefined,
        ExcludeProbes: args.excludeProbes.length > 0 ? args.excludeProbes : undefined,
    });

    if (args.summaryOnly) {
        if (args.reportJson) {
            await fs.mkdir(path.dirname(path.resolve(args.reportJson)), { recursive: true });
            const summary = engine.FormatSecuritySummaryOnly(Scorecard);
            await fs.writeFile(args.reportJson, JSON.stringify(summary, null, 2), 'utf8');
        }
        return Scorecard;
    }

    if (args.reportJson) {
        await fs.mkdir(path.dirname(path.resolve(args.reportJson)), { recursive: true });
        await fs.writeFile(args.reportJson, JSON.stringify(Scorecard, null, 2), 'utf8');
    }
    if (args.reportMd) {
        await fs.mkdir(path.dirname(path.resolve(args.reportMd)), { recursive: true });
        await fs.writeFile(args.reportMd, engine.FormatSecurityScorecardMarkdown(Scorecard), 'utf8');
    }

    console.log(
        `\nLive Security Verification Summary [${Scorecard.Profile}]: ` +
            `${Scorecard.Summary.Passed} passed, ${Scorecard.Summary.Failed} failed, ${Scorecard.Summary.Skipped} skipped ` +
            `(${Scorecard.Summary.Total} total, Gate >= ${Scorecard.SeverityGate}: ${Scorecard.GatePassed ? 'PASS' : 'FAIL'}, SHA-256: ${Scorecard.ScorecardSha256.slice(0, 16)}...)`
    );

    return Scorecard;
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntryPoint) {
    runCli()
        .then((scorecard) => {
            process.exit(scorecard.GatePassed ? 0 : 1);
        })
        .catch((err) => {
            console.error('Verification harness failed:', err instanceof Error ? err.message : String(err));
            process.exit(1);
        });
}
