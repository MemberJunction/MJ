/**
 * Step 1: Deterministic Release Preflight.
 *
 * Verifies:
 *   1. Git tree/branch hygiene and pinned SHA resolution
 *   2. GitHub App token / ruleset bypass readiness (fail-closed in live mode)
 *   3. Parallel npm package validation (`--strict`, 4-tier Visibility Policy, 2-day expiry warning)
 *   4. #8482 mixed-changeset & line bump-level guard
 *   5. AI model metadata duplicate, DriverClass, & cost-status scan (`metadata/ai-models/`)
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkMixedChangesets } from './mixed-changeset-guard.mjs';
import {
    DEFAULT_VISIBILITY_POLICY,
    VISIBILITY_TIERS,
    evaluateSeedVisibilityGuard,
    loadVisibilityPolicy,
    resolvePackageVisibility,
} from './visibility-policy.mjs';
import {
    discoverWorkspacePackageManifests,
    validateNpmPackages,
} from '../../../.github/scripts/validate-npm-packages.mjs';

const VALID_COST_STATUSES = new Set(['Active', 'Expired']);

/**
 * Scan `metadata/ai-models/` JSON files for:
 *   - Hard errors: invalid JSON, duplicate AI Model Name, missing `DriverClass` on an Active
 *     `Inference Provider` vendor row, or invalid `MJ: AI Model Costs.Status` (e.g. `Inactive`
 *     instead of `Active` / `Expired`).
 *   - Advisory warnings: multiple active models sharing the same `(VendorID, APIName, DriverClass)`
 *     tuple (can be legitimate for aliased endpoints, so surfaced clearly without false-failing).
 *
 * @param {string} repoRoot
 */
export function scanAiModelMetadata(repoRoot) {
    const modelsDir = join(repoRoot, 'metadata', 'ai-models');
    if (!existsSync(modelsDir)) {
        return { ok: true, scannedFiles: 0, modelCount: 0, issues: [], warnings: [] };
    }

    const files = [];
    const stack = [modelsDir];
    while (stack.length > 0) {
        const dir = stack.pop();
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) stack.push(full);
            else if (
                entry.isFile() &&
                entry.name.endsWith('.json') &&
                !entry.name.startsWith('.mj-') &&
                entry.name !== 'package.json'
            ) {
                files.push(full);
            }
        }
    }

    const seenNames = new Map();
    const seenApiTuples = new Map();
    const issues = [];
    const warnings = [];
    let modelCount = 0;

    for (const file of files.sort()) {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(file, 'utf8'));
        } catch (err) {
            issues.push({ file, code: 'INVALID_JSON', message: err.message });
            continue;
        }
        const records = Array.isArray(parsed) ? parsed : [parsed];
        for (const rec of records) {
            if (!rec || typeof rec !== 'object' || !rec.fields || typeof rec.fields !== 'object') continue;
            modelCount++;
            const name = rec.fields.Name;
            const modelType = rec.fields.AIModelTypeID ?? '';
            const modelActive = rec.fields.IsActive !== false;
            const modelId = rec.primaryKey?.ID ?? name ?? '(unnamed)';

            if (typeof name === 'string' && name.trim().length > 0) {
                const key = name.trim().toLowerCase();
                if (seenNames.has(key)) {
                    issues.push({
                        file,
                        code: 'DUPLICATE_AI_MODEL_NAME',
                        message: `Duplicate AI Model Name "${name}" (already seen in ${seenNames.get(key)})`,
                    });
                } else {
                    seenNames.set(key, file);
                }
            }

            // Inspect related MJ: AI Model Vendors (only Inference Provider rows carry DriverClass)
            const vendorRows = rec.relatedEntities?.['MJ: AI Model Vendors'];
            if (Array.isArray(vendorRows)) {
                for (const vr of vendorRows) {
                    const vf = vr?.fields;
                    if (!vf || typeof vf !== 'object') continue;
                    const isInferenceProvider = String(vf.TypeID ?? '').includes('Inference Provider');
                    if (!isInferenceProvider) continue;

                    const vStatus = vf.Status;
                    const vDriver = vf.DriverClass;
                    const vApi = vf.APIName ?? rec.fields.APIName;
                    const vVendor = vf.VendorID ?? 'unknown-vendor';

                    if (modelActive && vStatus === 'Active' && (typeof vDriver !== 'string' || vDriver.trim() === '')) {
                        issues.push({
                            file,
                            code: 'MISSING_DRIVER_CLASS',
                            message: `Active Inference Provider for "${name ?? modelId}" is missing DriverClass`,
                        });
                    }
                    if (modelActive && vStatus === 'Active' && typeof vApi === 'string' && vApi.trim() !== '') {
                        const tupleKey = `${String(vVendor).toLowerCase()}::${vApi.trim().toLowerCase()}::${String(vDriver ?? '').toLowerCase()}::${String(modelType).toLowerCase()}`;
                        if (seenApiTuples.has(tupleKey)) {
                            warnings.push({
                                file,
                                code: 'SHARED_VENDOR_API_NAME',
                                message: `Shared active Inference Provider (Vendor, APIName, DriverClass, ModelType) "${vApi}" between "${seenApiTuples.get(tupleKey)}" and "${name ?? modelId}"`,
                            });
                        } else {
                            seenApiTuples.set(tupleKey, name ?? modelId);
                        }
                    }
                }
            }

            // Inspect related MJ: AI Model Costs (Status must be Active or Expired — never Inactive)
            const costRows = rec.relatedEntities?.['MJ: AI Model Costs'];
            if (Array.isArray(costRows)) {
                for (const cr of costRows) {
                    const status = cr?.fields?.Status;
                    if (typeof status === 'string' && !VALID_COST_STATUSES.has(status)) {
                        issues.push({
                            file,
                            code: 'INVALID_AI_MODEL_COST_STATUS',
                            message: `AI Model Cost row on "${name ?? modelId}" has invalid Status "${status}" (must be Active or Expired)`,
                        });
                    }
                }
            }
        }
    }

    return {
        ok: issues.length === 0,
        scannedFiles: files.length,
        modelCount,
        issues,
        warnings,
    };
}

function runGit(repoRoot, args) {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * Determine whether a discovered manifest is an npm-scoped or policy-governed publishable candidate.
 * Unscoped local demo/test scripts (e.g. `test-vectorization`) that neither carry a scope nor
 * declare `publishConfig.access` or explicit policy entries are excluded from npm publishing.
 */
function isPublishScopeCandidate(name, pkgJson, policy) {
    if (name.startsWith('@')) return true;
    if (pkgJson?.publishConfig && typeof pkgJson.publishConfig === 'object' && pkgJson.publishConfig.access) {
        return true;
    }
    if (Array.isArray(policy.restrictedPackages) && policy.restrictedPackages.includes(name)) return true;
    if (policy.packageOverrides && Object.prototype.hasOwnProperty.call(policy.packageOverrides, name)) return true;
    return false;
}

/**
 * Run Step 1: Preflight.
 */
export async function runPreflight({
    repoRoot,
    mode,
    line,
    pinnedSha,
    dryRun,
    visibilityPolicyPath = null,
    fetchFn = null,
    skipRegistryNetwork = false,
}) {
    const policy = visibilityPolicyPath ? loadVisibilityPolicy(visibilityPolicyPath) : { ...DEFAULT_VISIBILITY_POLICY };
    const checks = {};
    const errors = [];
    const warnings = [];

    // 1. Git tree & branch hygiene
    const headSha = runGit(repoRoot, ['rev-parse', 'HEAD']);
    const resolvedPinnedSha = pinnedSha ? runGit(repoRoot, ['rev-parse', '--verify', `${pinnedSha}^{commit}`]) : headSha;
    const currentBranch = runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const statusPorcelain = runGit(repoRoot, ['status', '--porcelain']);
    const dirtyFiles = statusPorcelain ? statusPorcelain.split('\n').filter(Boolean) : [];

    const headMatchesPin = headSha === resolvedPinnedSha;
    checks.gitHygiene = {
        ok: dryRun ? true : dirtyFiles.length === 0 && headMatchesPin,
        currentBranch,
        headSha,
        resolvedPinnedSha,
        headMatchesPin,
        dirtyCount: dirtyFiles.length,
        dirtySample: dirtyFiles.slice(0, 10),
    };
    if (!dryRun && dirtyFiles.length > 0) {
        errors.push(`working tree is dirty (${dirtyFiles.length} uncommitted path(s)); clean before live release`);
    } else if (dryRun && dirtyFiles.length > 0) {
        warnings.push(`working tree has ${dirtyFiles.length} uncommitted path(s) (tolerated in --dry-run)`);
    }
    // R2-H4: In live mode, verify HEAD matches the pinned commit so preflight validates the exact tree being cut
    if (!dryRun && !headMatchesPin) {
        errors.push(
            `HEAD (${headSha.slice(0, 12)}) does not match pinned commit (${resolvedPinnedSha.slice(0, 12)}); checkout the pinned SHA before live release`
        );
    } else if (dryRun && !headMatchesPin) {
        warnings.push(
            `HEAD (${headSha.slice(0, 12)}) differs from resolved pinned commit (${resolvedPinnedSha.slice(0, 12)}) (tolerated in --dry-run)`
        );
    }

    // 2. GitHub App token / bypass check (fail-closed in live mode)
    const hasAppTokenEnv = Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.APP_PRIVATE_KEY);
    checks.githubAppToken = {
        ok: dryRun ? true : hasAppTokenEnv,
        mode: dryRun ? 'dry-run-simulated' : 'live-fail-closed',
        credentialDetected: hasAppTokenEnv,
        verifyWorkflow: '.github/workflows/verify-release-app-token.yml',
    };
    if (!dryRun && !hasAppTokenEnv) {
        errors.push('no GitHub App or GH_TOKEN credential detected; run verify-release-app-token.yml before live release');
    }

    // 3. 4-Tier Visibility Policy & Parallel npm Package Inventory
    const manifests = discoverWorkspacePackageManifests(repoRoot);
    const visibilityViolations = [];
    const tierCounts = {
        [VISIBILITY_TIERS.PUBLIC_PUBLIC]: 0,
        [VISIBILITY_TIERS.PUBLIC_PRIVATE]: 0,
        [VISIBILITY_TIERS.RESTRICTED]: 0,
        [VISIBILITY_TIERS.WORKSPACE_PRIVATE]: 0,
    };
    let unscopedLocalSkipped = 0;
    const publishablePackages = [];

    const manifestParseErrors = [];
    for (const entry of manifests) {
        // A-M5: Propagate manifest parse errors so broken package.json ALWAYS fails preflight!
        if (entry.parseError) {
            manifestParseErrors.push({ filePath: entry.filePath, error: entry.parseError });
            errors.push(`[MANIFEST_PARSE_ERROR] ${entry.filePath}: ${entry.parseError}`);
            continue;
        }
        if (!entry.pkgJson || typeof entry.pkgJson.name !== 'string') continue;
        const name = entry.pkgJson.name;
        if (!isPublishScopeCandidate(name, entry.pkgJson, policy)) {
            unscopedLocalSkipped++;
            continue;
        }
        const vis = resolvePackageVisibility({ name, pkgJson: entry.pkgJson, policy });
        tierCounts[vis.tier] = (tierCounts[vis.tier] ?? 0) + 1;
        if (vis.tier === VISIBILITY_TIERS.WORKSPACE_PRIVATE) {
            // A-H9: Fail closed if policy designates workspace-private without "private": true in manifest!
            if (entry.pkgJson.private !== true) {
                const msg = `POLICY_MANIFEST_MISMATCH: ${name} is designated workspace-private by policy, but ${entry.filePath} lacks "private": true (Changesets would still publish it)`;
                visibilityViolations.push({ name, tier: vis.tier, violations: [msg] });
            }
            continue;
        }
        publishablePackages.push({ name, tier: vis.tier, filePath: entry.filePath });

        // Enforce 4-tier Visibility Guard: hard-refuse restricted packages on public publish paths!
        const requestedAccess = entry.pkgJson.publishConfig?.access === 'restricted' ? 'restricted' : 'public';
        if (vis.tier === VISIBILITY_TIERS.RESTRICTED) {
            const guard = evaluateSeedVisibilityGuard({
                name,
                requestedAccess: 'public',
                requestedProvenance: true,
                pkgJson: entry.pkgJson,
                policy,
            });
            if (!guard.allowed && requestedAccess === 'public') {
                visibilityViolations.push({
                    name,
                    tier: vis.tier,
                    violations: guard.violations,
                    safeCommand: guard.safeCommand,
                });
            }
        }
    }

    if (visibilityViolations.length > 0) {
        for (const v of visibilityViolations) {
            errors.push(...v.violations);
        }
    }

    let npmValidation;
    // R2-H1: Always run real read-only npm registry GETs in --dry-run unless --offline explicitly disables network!
    if (skipRegistryNetwork) {
        npmValidation = {
            ok: visibilityViolations.length === 0 && manifestParseErrors.length === 0,
            strict: true,
            offlineDryRun: true,
            totalDiscovered: manifests.length,
            publishableCount: publishablePackages.length,
            unscopedLocalSkipped,
            tierCounts,
            visibilityViolations,
            parseErrors: manifestParseErrors,
            missing: [],
            expiryWarnings: [],
        };
    } else {
        const res = await validateNpmPackages({
            repoRoot,
            strict: true,
            policy,
            manifests,
            ...(fetchFn ? { fetchFn } : {}),
        });
        npmValidation = {
            ...res,
            publishableCount: publishablePackages.length,
            unscopedLocalSkipped,
            tierCounts,
            visibilityViolations,
        };
        if (!res.ok) {
            if (mode === 'lts-cyber-fast-track' && res.missing.length > 0) {
                errors.push(
                    `lts-cyber-fast-track refuses brand-new npm packages (${res.missing.map((m) => m.name).join(', ')}) to guarantee 0 interactive 2FA prompts`
                );
            } else if (res.missing.length > 0) {
                errors.push(`${res.missing.length} package(s) missing on npm: ${res.missing.map((m) => m.name).join(', ')}`);
            }
            for (const ve of res.visibilityErrors) errors.push(ve.error);
            for (const ne of res.networkErrors) errors.push(`npm check error for ${ne.name}: ${ne.error}`);
            for (const pe of res.parseErrors ?? []) {
                const msg = `[MANIFEST_PARSE_ERROR] ${pe.filePath}: ${pe.error}`;
                if (!errors.includes(msg)) errors.push(msg);
            }
        }
        for (const w of res.expiryWarnings) {
            warnings.push(`[2-day trusted-publisher expiry] ${w.name}: ${w.reason}`);
        }
    }
    checks.npmPackages = npmValidation;

    // 4. #8482 Mixed-Changeset & Line Bump-Level Guard
    const changesetCheck = checkMixedChangesets({ repoRoot, line });
    checks.mixedChangesets = changesetCheck;
    if (!changesetCheck.ok) {
        for (const v of changesetCheck.violations) {
            errors.push(`[${v.code}] ${v.file}: ${v.message}`);
        }
    }

    // 5. AI Model Metadata Duplicate, DriverClass, & Cost-Status Scan
    const aiModels = scanAiModelMetadata(repoRoot);
    checks.aiModels = aiModels;
    for (const w of aiModels.warnings) {
        warnings.push(`[${w.code}] ${w.message}`);
    }
    if (!aiModels.ok) {
        for (const iss of aiModels.issues) {
            if (mode === 'lts-cyber-fast-track') {
                warnings.push(`[cyber-fast-track informational] ${iss.code}: ${iss.message}`);
            } else {
                errors.push(`[${iss.code}] ${iss.message}`);
            }
        }
    }

    const ok = errors.length === 0;
    return {
        status: ok ? 'passed' : 'failed',
        ok,
        resolvedPinnedSha,
        summary: ok
            ? `Preflight passed (${publishablePackages.length} publishable pkgs, ${changesetCheck.checkedFiles} active changesets, ${aiModels.modelCount} AI models scanned, ${warnings.length} warning(s))`
            : `Preflight failed with ${errors.length} error(s): ${errors[0]}`,
        checks,
        warnings,
        errors,
    };
}
