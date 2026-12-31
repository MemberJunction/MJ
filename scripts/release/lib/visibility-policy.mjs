/**
 * 4-Tier Package Visibility & Seed Policy.
 *
 * Security invariant (monotonic fail-closed):
 *   1. `public-public`     (rank 0) — Public package in public repo (`--provenance --access public`)
 *   2. `public-private`    (rank 1) — Public package in private repo (`--access public`, NO `--provenance`)
 *   3. `restricted`        (rank 2) — Restricted package (BOTH `--access public` AND `--provenance` REFUSED)
 *   4. `workspace-private` (rank 3) — `"private": true` in package.json (never published)
 *
 * Explicit `--tier` overrides may ONLY raise restrictiveness (higher rank) — they can NEVER
 * loosen a package that is restricted by `publishConfig.access`, policy scope/lists, or `"private": true`.
 *
 * Pure Node.js stdlib.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const VISIBILITY_TIERS = Object.freeze({
    PUBLIC_PUBLIC: 'public-public',
    PUBLIC_PRIVATE: 'public-private',
    RESTRICTED: 'restricted',
    WORKSPACE_PRIVATE: 'workspace-private',
});

const TIER_RANK = Object.freeze({
    [VISIBILITY_TIERS.PUBLIC_PUBLIC]: 0,
    [VISIBILITY_TIERS.PUBLIC_PRIVATE]: 1,
    [VISIBILITY_TIERS.RESTRICTED]: 2,
    [VISIBILITY_TIERS.WORKSPACE_PRIVATE]: 3,
});

export const VALID_VISIBILITY_TIERS = new Set(Object.values(VISIBILITY_TIERS));

export const DEFAULT_VISIBILITY_POLICY = Object.freeze({
    defaultTier: VISIBILITY_TIERS.PUBLIC_PUBLIC,
    repositoryVisibility: 'public',
    allowedPublicScopes: ['@memberjunction/'],
    restrictedScopes: [],
    restrictedPackages: [],
    packageOverrides: {},
});

export function loadVisibilityPolicy(policyPath) {
    if (!policyPath) return { ...DEFAULT_VISIBILITY_POLICY };
    if (!existsSync(policyPath)) {
        throw new Error(`visibility policy file not found: ${policyPath}`);
    }
    const raw = JSON.parse(readFileSync(policyPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`visibility policy at ${policyPath} must be a JSON object`);
    }
    const defaultTier = raw.defaultTier ?? DEFAULT_VISIBILITY_POLICY.defaultTier;
    if (!VALID_VISIBILITY_TIERS.has(defaultTier)) {
        throw new Error(`invalid defaultTier "${defaultTier}" in ${policyPath}`);
    }
    const packageOverrides = raw.packageOverrides ?? {};
    for (const [pkg, tier] of Object.entries(packageOverrides)) {
        if (!VALID_VISIBILITY_TIERS.has(tier)) {
            throw new Error(`invalid packageOverrides["${pkg}"] = "${tier}" in ${policyPath}`);
        }
    }
    return {
        defaultTier,
        repositoryVisibility: raw.repositoryVisibility ?? 'public',
        allowedPublicScopes: Array.isArray(raw.allowedPublicScopes)
            ? raw.allowedPublicScopes
            : DEFAULT_VISIBILITY_POLICY.allowedPublicScopes,
        restrictedScopes: Array.isArray(raw.restrictedScopes) ? raw.restrictedScopes : [],
        restrictedPackages: Array.isArray(raw.restrictedPackages) ? raw.restrictedPackages : [],
        packageOverrides,
    };
}

/**
 * Resolve the effective visibility tier for a single package.
 * Enforces monotonic restrictiveness: an `explicitTier` can ONLY make the verdict MORE
 * restrictive than what `package.json` + `policy` dictate, NEVER less restrictive (closing H3).
 */
export function resolvePackageVisibility({
    name,
    pkgJson = null,
    policy = DEFAULT_VISIBILITY_POLICY,
    explicitTier = null,
    requireManifest = false,
}) {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('package name is required for visibility resolution');
    }

    if (explicitTier !== null && explicitTier !== undefined && !VALID_VISIBILITY_TIERS.has(explicitTier)) {
        throw new Error(`invalid visibility tier "${explicitTier}" (expected one of ${[...VALID_VISIBILITY_TIERS].join(', ')})`);
    }

    let baseTier;
    let reason;

    if (pkgJson && pkgJson.private === true) {
        baseTier = VISIBILITY_TIERS.WORKSPACE_PRIVATE;
        reason = 'package.json sets "private": true';
    } else if (
        pkgJson &&
        pkgJson.publishConfig &&
        typeof pkgJson.publishConfig === 'object' &&
        pkgJson.publishConfig.access === 'restricted'
    ) {
        baseTier = VISIBILITY_TIERS.RESTRICTED;
        reason = 'package.json publishConfig.access is "restricted"';
    } else if (Array.isArray(policy.restrictedPackages) && policy.restrictedPackages.includes(name)) {
        baseTier = VISIBILITY_TIERS.RESTRICTED;
        reason = 'listed in policy.restrictedPackages';
    } else if (
        Array.isArray(policy.restrictedScopes) &&
        policy.restrictedScopes.some((scope) => name.startsWith(scope.endsWith('/') ? scope : `${scope}/`))
    ) {
        baseTier = VISIBILITY_TIERS.RESTRICTED;
        reason = 'matches policy.restrictedScopes';
    } else if (
        Array.isArray(policy.allowedPublicScopes) &&
        policy.allowedPublicScopes.length > 0 &&
        !policy.allowedPublicScopes.some((scope) => name.startsWith(scope.endsWith('/') ? scope : `${scope}/`))
    ) {
        baseTier = VISIBILITY_TIERS.RESTRICTED;
        reason = `scope is outside policy.allowedPublicScopes (${policy.allowedPublicScopes.join(', ')})`;
    } else if (requireManifest && !pkgJson) {
        // Fail closed when manifest is absent: an unlisted external package cannot prove it is public
        baseTier = VISIBILITY_TIERS.RESTRICTED;
        reason = 'no workspace package.json manifest found (fail-closed: cannot prove package is public)';
    } else if (policy.packageOverrides && Object.prototype.hasOwnProperty.call(policy.packageOverrides, name)) {
        baseTier = policy.packageOverrides[name];
        reason = `policy.packageOverrides["${name}"]`;
    } else if (policy.repositoryVisibility === 'private') {
        baseTier = VISIBILITY_TIERS.PUBLIC_PRIVATE;
        reason = 'private source repository (provenance unavailable)';
    } else {
        baseTier = policy.defaultTier ?? VISIBILITY_TIERS.PUBLIC_PUBLIC;
        reason = `policy defaultTier (${baseTier})`;
    }

    // Explicit tier can ONLY increase restrictiveness, never weaken baseTier
    let tier = baseTier;
    if (explicitTier && TIER_RANK[explicitTier] > TIER_RANK[baseTier]) {
        tier = explicitTier;
        reason = `explicit tier override (${explicitTier}; tightened from ${baseTier})`;
    }

    switch (tier) {
        case VISIBILITY_TIERS.PUBLIC_PUBLIC:
            return {
                name,
                tier,
                allowPublish: true,
                allowPublicAccess: true,
                allowProvenance: true,
                requiresAuthRead: false,
                reason,
            };
        case VISIBILITY_TIERS.PUBLIC_PRIVATE:
            return {
                name,
                tier,
                allowPublish: true,
                allowPublicAccess: true,
                allowProvenance: false,
                requiresAuthRead: false,
                reason,
            };
        case VISIBILITY_TIERS.RESTRICTED:
            return {
                name,
                tier,
                allowPublish: true,
                allowPublicAccess: false,
                allowProvenance: false,
                requiresAuthRead: true,
                reason,
            };
        case VISIBILITY_TIERS.WORKSPACE_PRIVATE:
            return {
                name,
                tier,
                allowPublish: false,
                allowPublicAccess: false,
                allowProvenance: false,
                requiresAuthRead: false,
                reason,
            };
        default:
            throw new Error(`unhandled visibility tier: ${tier}`);
    }
}

export function evaluateSeedVisibilityGuard({
    name,
    requestedAccess = 'public',
    requestedProvenance = true,
    pkgJson = null,
    policy = DEFAULT_VISIBILITY_POLICY,
    explicitTier = null,
    requireManifest = false,
}) {
    const resolution = resolvePackageVisibility({ name, pkgJson, policy, explicitTier, requireManifest });
    const violations = [];

    if (!resolution.allowPublish) {
        violations.push(
            `REFUSED: ${name} is tier "${resolution.tier}" (${resolution.reason}) and must never be seeded or published to npm.`
        );
    }
    if (requestedAccess === 'public' && !resolution.allowPublicAccess) {
        violations.push(
            `REFUSED: --access public is forbidden for ${name} (tier "${resolution.tier}": ${resolution.reason}) to prevent accidental public exposure of a restricted package.`
        );
    }
    if (requestedProvenance && !resolution.allowProvenance) {
        violations.push(
            `REFUSED: --provenance is forbidden for ${name} (tier "${resolution.tier}": ${resolution.reason}); npm provenance requires a public package published from a public repository.`
        );
    }

    let safeCommand = null;
    if (resolution.tier === VISIBILITY_TIERS.PUBLIC_PUBLIC) {
        safeCommand = 'npm publish --provenance --access public --tag seed';
    } else if (resolution.tier === VISIBILITY_TIERS.PUBLIC_PRIVATE) {
        safeCommand = 'npm publish --access public --tag seed';
    } else if (resolution.tier === VISIBILITY_TIERS.RESTRICTED) {
        safeCommand = 'npm publish --access restricted --tag seed';
    }

    return {
        allowed: violations.length === 0,
        resolution,
        violations,
        safeCommand,
        manifestMissingWarning: !pkgJson,
    };
}

export function findWorkspacePackageJson(repoRoot, pkgName) {
    const rootPkgPath = join(repoRoot, 'package.json');
    if (!existsSync(rootPkgPath)) return null;
    try {
        const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
        if (rootPkg.name === pkgName) return rootPkg;
    } catch {
        return null;
    }
    return null;
}
