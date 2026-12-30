#!/usr/bin/env node
/**
 * Parallel npm package existence, visibility-policy, and 2-day unseeded trusted-publisher
 * expiry validator.
 *
 * Replaces the serial `npm view` loop (which took 4m23s across 421+ packages) with a bounded
 * parallel HTTP pool (concurrency 20 by default -> ~10-15s). Invoked by
 * `.github/scripts/validate-npm-packages.sh` and `scripts/release/release-train.mjs`.
 */

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    DEFAULT_VISIBILITY_POLICY,
    VISIBILITY_TIERS,
    loadVisibilityPolicy,
    resolvePackageVisibility,
} from '../../scripts/release/lib/visibility-policy.mjs';

export const DEFAULT_CONCURRENCY = 20;
export const DEFAULT_REGISTRY_URL = 'https://registry.npmjs.org';
export const DEFAULT_SCOPE = '@memberjunction/';
export const TRUSTED_PUBLISHER_EXPIRY_HOURS = 48;
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;

export function discoverWorkspacePackageManifests(repoRoot) {
    const packagesRoot = join(repoRoot, 'packages');
    if (!existsSync(packagesRoot)) return [];

    const results = [];
    const stack = [packagesRoot];
    while (stack.length > 0) {
        const dir = stack.pop();
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
            } else if (entry.isFile() && entry.name === 'package.json') {
                try {
                    const pkgJson = JSON.parse(readFileSync(full, 'utf8'));
                    results.push({ filePath: full, pkgJson });
                } catch (err) {
                    results.push({ filePath: full, pkgJson: null, parseError: err.message });
                }
            }
        }
    }
    return results.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

export function encodePackageName(pkgName) {
    return pkgName.replace('/', '%2f');
}

export function inspectTrustedPublisherExpiry(
    packument,
    nowMs = Date.now(),
    expiryWindowHours = TRUSTED_PUBLISHER_EXPIRY_HOURS
) {
    if (!packument || typeof packument !== 'object') {
        return { warning: false, reason: null, ageHours: null };
    }
    const versions = packument.versions && typeof packument.versions === 'object' ? Object.keys(packument.versions) : [];
    const distTags = packument['dist-tags'] && typeof packument['dist-tags'] === 'object' ? packument['dist-tags'] : {};
    const timeMap = packument.time && typeof packument.time === 'object' ? packument.time : {};

    const PLACEHOLDER_VERSIONS = new Set(['0.0.0', '0.0.1', '0.0.0-placeholder']);
    const hasRealRelease = versions.some((v) => !v.includes('-seed.') && !PLACEHOLDER_VERSIONS.has(v));
    const createdIso = typeof timeMap.created === 'string' ? timeMap.created : null;
    const createdMs = createdIso ? Date.parse(createdIso) : Number.NaN;
    const ageHours = Number.isNaN(createdMs) ? null : Math.max(0, (nowMs - createdMs) / 3_600_000);

    const hasSeedTag = typeof distTags.seed === 'string' && distTags.seed.length > 0;
    if (!hasRealRelease && !hasSeedTag) {
        return {
            warning: true,
            ageHours,
            reason:
                'package has no seed or production publish yet' +
                (ageHours !== null ? ` (created ${ageHours.toFixed(1)}h ago)` : '') +
                ` — npm expires unseeded trusted-publisher configurations after ${expiryWindowHours}h (2 days); seed immediately!`,
        };
    }

    return { warning: false, reason: null, ageHours };
}

async function fetchPackagePackument(pkgName, { registryUrl, fetchFn, authToken, timeoutMs, sleepFn }) {
    const url = `${registryUrl.replace(/\/$/, '')}/${encodePackageName(pkgName)}`;
    const headers = { accept: 'application/json' };
    if (authToken) {
        headers.authorization = `Bearer ${authToken}`;
    }

    let lastErr = null;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetchFn(url, { headers, signal: controller.signal });
            if (res.status === 404) {
                return { status: 'missing', httpStatus: 404, packument: null };
            }
            if (res.status === 401 || res.status === 403) {
                return { status: 'auth_error', httpStatus: res.status, packument: null };
            }
            if (res.ok) {
                // A-L1: Keep timeout active through body consumption; clear in finally.
                const packument = await res.json();
                return { status: 'exists', httpStatus: res.status, packument };
            }
            lastErr = new Error(`HTTP ${res.status}`);
        } catch (err) {
            lastErr = err;
        } finally {
            clearTimeout(timer);
        }
        if (attempt < MAX_RETRIES) {
            await sleepFn(RETRY_BASE_DELAY_MS * attempt);
        }
    }
    return { status: 'error', httpStatus: 0, error: lastErr?.message ?? 'unknown registry error', packument: null };
}

async function runPool(items, concurrency, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const laneCount = Math.max(1, Math.min(concurrency, items.length));
    const lanes = Array.from({ length: laneCount }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            results[idx] = await worker(items[idx], idx);
        }
    });
    await Promise.all(lanes);
    return results;
}

export async function validateNpmPackages({
    repoRoot,
    strict = true,
    concurrency = DEFAULT_CONCURRENCY,
    scope = DEFAULT_SCOPE,
    registryUrl = DEFAULT_REGISTRY_URL,
    policy = DEFAULT_VISIBILITY_POLICY,
    authToken = process.env.NPM_READ_TOKEN || process.env.NPM_TOKEN || null,
    expiryWarnHours = TRUSTED_PUBLISHER_EXPIRY_HOURS,
    manifests = null,
    fetchFn = globalThis.fetch,
    nowMs = Date.now(),
    sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
    const startedAt = Date.now();
    const discovered = manifests ?? discoverWorkspacePackageManifests(repoRoot);
    if (discovered.length === 0) {
        throw new Error(`No package.json files found under ${join(repoRoot, 'packages')}`);
    }

    const parseErrors = [];
    const privateSkipped = [];
    const outOfScopeSkipped = [];
    const manifestVisibilityErrors = [];
    const toCheck = [];

    for (const entry of discovered) {
        if (!entry.pkgJson) {
            parseErrors.push({ filePath: entry.filePath, error: entry.parseError ?? 'invalid JSON' });
            continue;
        }
        const name = entry.pkgJson.name;
        if (typeof name !== 'string' || !name.startsWith(scope)) {
            outOfScopeSkipped.push(entry.filePath);
            continue;
        }
        const vis = resolvePackageVisibility({ name, pkgJson: entry.pkgJson, policy });
        if (vis.tier === VISIBILITY_TIERS.WORKSPACE_PRIVATE) {
            // A-H9: Fail closed if policy designates workspace-private yet package.json lacks "private": true
            if (entry.pkgJson.private !== true) {
                manifestVisibilityErrors.push({
                    name,
                    tier: vis.tier,
                    error: `POLICY_MANIFEST_MISMATCH: ${name} is designated workspace-private by policy, but ${entry.filePath} lacks "private": true (Changesets would still publish it)`,
                });
                continue;
            }
            privateSkipped.push({ name, filePath: entry.filePath });
            continue;
        }
        toCheck.push({ name, filePath: entry.filePath, visibility: vis });
    }

    const checked = await runPool(toCheck, concurrency, async (item) => {
        const tokenForItem = item.visibility.requiresAuthRead ? authToken : null;
        if (item.visibility.requiresAuthRead && !tokenForItem) {
            return {
                ...item,
                status: 'restricted_unauthenticated',
                httpStatus: 0,
                expiryWarning: null,
                error:
                    `Package ${item.name} is restricted (${item.visibility.reason}) and requires an authenticated read token ` +
                    `(NPM_READ_TOKEN) to verify; never probe or seed restricted packages as public.`,
            };
        }
        const probe = await fetchPackagePackument(item.name, {
            registryUrl,
            fetchFn,
            authToken: tokenForItem,
            timeoutMs: REQUEST_TIMEOUT_MS,
            sleepFn,
        });
        const expiry =
            probe.status === 'exists'
                ? inspectTrustedPublisherExpiry(probe.packument, nowMs, expiryWarnHours)
                : { warning: false, reason: null, ageHours: null };
        return {
            ...item,
            status: probe.status,
            httpStatus: probe.httpStatus,
            error: probe.error ?? null,
            expiryWarning: expiry.warning ? expiry.reason : null,
            ageHours: expiry.ageHours,
        };
    });

    const missing = checked.filter((c) => c.status === 'missing');
    const networkErrors = checked.filter((c) => c.status === 'error' || c.status === 'auth_error');
    const visibilityErrors = [
        ...manifestVisibilityErrors,
        ...checked
            .filter((c) => c.status === 'restricted_unauthenticated')
            .map((v) => ({ name: v.name, tier: v.visibility.tier, error: v.error })),
    ];
    const expiryWarnings = checked.filter((c) => c.expiryWarning !== null);
    const existing = checked.filter((c) => c.status === 'exists');

    const failed =
        parseErrors.length > 0 ||
        networkErrors.length > 0 ||
        visibilityErrors.length > 0 ||
        (strict && missing.length > 0);

    return {
        ok: !failed,
        strict,
        durationMs: Date.now() - startedAt,
        totalDiscovered: discovered.length,
        checkedCount: checked.length,
        existingCount: existing.length,
        privateSkippedCount: privateSkipped.length,
        missing: missing.map((m) => ({ name: m.name, tier: m.visibility.tier, filePath: m.filePath })),
        expiryWarnings: expiryWarnings.map((w) => ({
            name: w.name,
            reason: w.expiryWarning,
            ageHours: w.ageHours,
        })),
        visibilityErrors,
        networkErrors: networkErrors.map((e) => ({ name: e.name, httpStatus: e.httpStatus, error: e.error })),
        parseErrors,
    };
}

export function parseCliArgs(argv) {
    const args = {
        strict: true,
        concurrency: DEFAULT_CONCURRENCY,
        scope: DEFAULT_SCOPE,
        registryUrl: DEFAULT_REGISTRY_URL,
        visibilityPolicyPath: null,
        expiryWarnHours: TRUSTED_PUBLISHER_EXPIRY_HOURS,
        repoRoot: process.cwd(),
        json: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--strict') args.strict = true;
        else if (a === '--advisory') args.strict = false;
        else if (a === '--concurrency') args.concurrency = Number(argv[++i]);
        else if (a === '--scope') args.scope = argv[++i];
        else if (a === '--registry') args.registryUrl = argv[++i];
        else if (a === '--visibility-policy') args.visibilityPolicyPath = argv[++i];
        else if (a === '--expiry-warn-hours') args.expiryWarnHours = Number(argv[++i]);
        else if (a === '--repo-root') args.repoRoot = argv[++i];
        else if (a === '--json') args.json = true;
        else throw new Error(`unknown argument "${a}"`);
    }
    if (!Number.isInteger(args.concurrency) || args.concurrency < 1 || args.concurrency > 50) {
        throw new Error('--concurrency must be an integer between 1 and 50');
    }
    if (!Number.isFinite(args.expiryWarnHours) || args.expiryWarnHours <= 0) {
        throw new Error('--expiry-warn-hours must be a positive number');
    }
    return args;
}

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
    (async () => {
        try {
            const args = parseCliArgs(process.argv.slice(2));
            const policy = loadVisibilityPolicy(args.visibilityPolicyPath);
            const report = await validateNpmPackages({
                repoRoot: args.repoRoot,
                strict: args.strict,
                concurrency: args.concurrency,
                scope: args.scope,
                registryUrl: args.registryUrl,
                policy,
                expiryWarnHours: args.expiryWarnHours,
            });

            if (args.json) {
                console.log(JSON.stringify(report, null, 2));
                process.exit(report.ok ? 0 : 1);
            }

            const secs = (report.durationMs / 1000).toFixed(1);
            console.log(
                `🔍 Checked ${report.checkedCount} ${args.scope}* package(s) in ${secs}s ` +
                    `(concurrency=${args.concurrency}, private skipped=${report.privateSkippedCount}, total manifests=${report.totalDiscovered}).`
            );

            for (const w of report.expiryWarnings) {
                console.warn(`::warning::[2-day trusted-publisher expiry] ${w.name}: ${w.reason}`);
            }
            for (const v of report.visibilityErrors) {
                console.error(`::error::[visibility-policy] ${v.error}`);
            }
            for (const e of report.networkErrors) {
                console.error(`::error::Registry error checking ${e.name} (HTTP ${e.httpStatus}): ${e.error ?? 'failed'}`);
            }
            for (const p of report.parseErrors) {
                console.error(`::error::Failed to parse ${p.filePath}: ${p.error}`);
            }

            if (report.missing.length > 0) {
                const level = args.strict ? 'error' : 'warning';
                console.error(`\n❌ Found ${report.missing.length} package(s) missing from npm:`);
                for (const m of report.missing) {
                    console.error(`::${level}::${m.name} (${m.tier}) — NOT FOUND on npm`);
                }
                const publicMissing = report.missing.filter((m) => m.tier === VISIBILITY_TIERS.PUBLIC_PUBLIC);
                if (publicMissing.length > 0) {
                    console.error('\nSeed public packages (remember npm 2-day unseeded trusted-publisher expiry):');
                    console.error(`  .github/scripts/seed-new-npm-package.sh ${publicMissing.map((m) => m.name).join(' ')}`);
                }
            } else if (report.ok) {
                console.log(`✅ All ${report.existingCount} publishable package(s) verified on npm!`);
            }

            process.exit(report.ok ? 0 : 1);
        } catch (err) {
            console.error(`::error::validate-npm-packages: ${err.message}`);
            process.exit(2);
        }
    })();
}
