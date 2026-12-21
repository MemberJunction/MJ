/**
 * @fileoverview Platform-agnostic Enterprise MDM `ControlPolicyCascade` shared by
 * `@memberjunction/browser-extension-core` and `@memberjunction/desktop-app`.
 *
 * Enforces non-overridable organizational MDM ceilings:
 * - `LockedServerUrl` / `AllowedServerUrls`
 * - `LockedSupportPermissionCeiling`
 * - `LockedExposureCeiling`
 * - `AllowDesktopControl` & `MaxDesktopLeaseDurationMs`
 * - `TenantOrganizationID`
 *
 * @module @memberjunction/ai-control-security-core
 */

import type {
    ControlExposureLevel,
    ControlPolicyCascadeInput,
    ControlPolicyCascadeResolution,
    EnterpriseManagedPolicy,
    ManagedServerUrlPolicyResolution,
    SupportPermissionLevel,
} from '../types/control-security-types.js';
import { SupportPermissionLadder } from '../ladder/SupportPermissionLadder.js';

const EXPOSURE_RANK: Readonly<Record<ControlExposureLevel, number>> = {
    none: 0,
    state: 1,
    pixels: 2,
};

const ROOT_ORIGIN_ALLOWED_PATHS: ReadonlySet<string> = new Set(['/', '/graphql', '/api/graphql']);

function sanitizeEffectiveServerUrl(rawUrl: unknown): string | null {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        const cleanPath = parsed.pathname.replace(/\/+$/, '');
        return `${parsed.origin}${cleanPath}`;
    } catch {
        return null;
    }
}

function hasDisallowedPathTraversal(pathname: string): boolean {
    const lower = pathname.toLowerCase();
    if (lower.includes('%2e') || lower.includes('\\')) {
        return true;
    }
    return pathname.split('/').some((seg) => seg === '..');
}

function matchesAllowedServerUrl(candidateUrl: string, allowEntry: string): boolean {
    const trimmedCandidate = candidateUrl.trim();
    const trimmedAllow = allowEntry.trim();
    if (!trimmedCandidate || !trimmedAllow) {
        return false;
    }
    try {
        const parsedCandidate = new URL(trimmedCandidate);
        const parsedAllow = new URL(trimmedAllow);
        if (
            (parsedCandidate.protocol !== 'http:' && parsedCandidate.protocol !== 'https:') ||
            (parsedAllow.protocol !== 'http:' && parsedAllow.protocol !== 'https:')
        ) {
            return false;
        }
        if (parsedCandidate.username || parsedCandidate.password) {
            return false;
        }
        if (hasDisallowedPathTraversal(parsedCandidate.pathname)) {
            return false;
        }
        if (parsedCandidate.origin.toLowerCase() !== parsedAllow.origin.toLowerCase()) {
            return false;
        }
        const candPath = parsedCandidate.pathname.replace(/\/+$/, '') || '/';
        const allowPath = parsedAllow.pathname.replace(/\/+$/, '') || '/';
        if (candPath === allowPath) {
            return true;
        }
        if (allowPath === '/') {
            return (
                !parsedCandidate.search &&
                !parsedCandidate.hash &&
                ROOT_ORIGIN_ALLOWED_PATHS.has(candPath.toLowerCase())
            );
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Platform-agnostic Enterprise MDM policy cascade resolver enforcing server URL locks,
 * perception exposure ceilings, and 5-tier {@link SupportPermissionLadder} ceilings.
 */
export class ControlPolicyCascade {
    /**
     * Type guard checking whether a runtime value is a valid {@link ControlExposureLevel}.
     */
    public static IsValidExposure(value: unknown): value is ControlExposureLevel {
        return value === 'none' || value === 'state' || value === 'pixels';
    }

    /**
     * Normalizes an untrusted or persisted {@link ControlExposureLevel}, failing closed to
     * `fallback` (default `'none'`) for unrecognized values.
     */
    public static NormalizeExposure(
        value: unknown,
        fallback: ControlExposureLevel = 'none'
    ): ControlExposureLevel {
        return this.IsValidExposure(value) ? value : fallback;
    }

    /**
     * Clamps a requested {@link ControlExposureLevel} to an MDM or enterprise exposure ceiling.
     * Unrecognized exposure or ceiling values fail closed to `'none'`.
     */
    public static ClampExposureToCeiling(
        requested: ControlExposureLevel,
        ceiling?: ControlExposureLevel | null
    ): ControlExposureLevel {
        const safeRequested = this.NormalizeExposure(requested, 'none');
        if (ceiling === undefined || ceiling === null) {
            return safeRequested;
        }
        const safeCeiling = this.NormalizeExposure(ceiling, 'none');
        return EXPOSURE_RANK[safeRequested] <= EXPOSURE_RANK[safeCeiling] ? safeRequested : safeCeiling;
    }

    /**
     * Resolves the effective server URL and allowlist compliance under MDM `LockedServerUrl` and
     * `AllowedServerUrls` policies.
     */
    public static ResolveManagedServerUrlPolicy(
        requestedServerUrl: string | undefined,
        brandDefaultServerUrl: string | undefined,
        managedPolicy?: EnterpriseManagedPolicy | null
    ): ManagedServerUrlPolicyResolution {
        const hasLockedField =
            managedPolicy?.LockedServerUrl !== undefined && managedPolicy.LockedServerUrl !== null;
        const lockedRaw =
            typeof managedPolicy?.LockedServerUrl === 'string'
                ? managedPolicy.LockedServerUrl.trim()
                : '';
        const lockedUrl = lockedRaw ? sanitizeEffectiveServerUrl(lockedRaw) : null;

        const hasAllowedField =
            managedPolicy?.AllowedServerUrls !== undefined &&
            managedPolicy.AllowedServerUrls !== null;
        const requestedRaw =
            typeof requestedServerUrl === 'string' ? requestedServerUrl.trim() : '';
        const fallbackRaw =
            typeof brandDefaultServerUrl === 'string' ? brandDefaultServerUrl.trim() : '';

        if (hasLockedField) {
            return resolveLockedServerUrl(lockedUrl, requestedRaw);
        }
        const candidateRaw = requestedRaw || fallbackRaw;
        if (hasAllowedField) {
            return resolveAllowedServerUrls(managedPolicy?.AllowedServerUrls, candidateRaw);
        }
        const sanitizedCandidate = candidateRaw ? sanitizeEffectiveServerUrl(candidateRaw) : null;
        return {
            EffectiveServerUrl: sanitizedCandidate,
            ServerUrlAllowed: !candidateRaw || sanitizedCandidate !== null,
            ServerUrlLockedByManagedPolicy: false,
        };
    }

    /**
     * Resolves platform-agnostic MDM exposure, support permission ceiling, desktop control
     * allow/duration limits, and server URL allowlist compliance.
     */
    public static ResolveManagedPolicy(input: ControlPolicyCascadeInput): ControlPolicyCascadeResolution {
        const managed = input.ManagedPolicy ?? null;
        const tenantOrgId =
            typeof managed?.TenantOrganizationID === 'string'
                ? managed.TenantOrganizationID.trim() || null
                : null;

        const exposureState = resolveExposurePolicy(input, managed);
        const permissionState = resolveSupportPermissionPolicy(input, managed);
        const serverPolicy = this.ResolveManagedServerUrlPolicy(
            input.RequestedServerUrl,
            input.BrandDefaultServerUrl,
            managed
        );

        const maxDurationRaw = managed?.MaxDesktopLeaseDurationMs;
        const maxDesktopLeaseDurationMs =
            typeof maxDurationRaw === 'number' && Number.isFinite(maxDurationRaw) && maxDurationRaw > 0
                ? Math.floor(maxDurationRaw)
                : null;

        const managedPolicyActive = Boolean(
            managed &&
                ((managed.LockedServerUrl !== undefined && managed.LockedServerUrl !== null) ||
                    (managed.AllowedServerUrls !== undefined && managed.AllowedServerUrls !== null) ||
                    permissionState.LockedByPolicy ||
                    exposureState.HasCeiling ||
                    managed.AllowDesktopControl === false ||
                    maxDesktopLeaseDurationMs !== null ||
                    tenantOrgId)
        );

        return {
            EffectiveExposure: exposureState.EffectiveExposure,
            ExposureLockedByManagedPolicy: exposureState.ExposureLocked,
            EffectiveSupportPermission: permissionState.EffectiveLevel,
            SupportPermissionCeiling: permissionState.Ceiling,
            SupportPermissionLockedByManagedPolicy: permissionState.LockedByPolicy,
            DesktopControlPermittedByPolicy: permissionState.DesktopPermitted,
            MaxDesktopLeaseDurationMs: maxDesktopLeaseDurationMs,
            EffectiveServerUrl: serverPolicy.EffectiveServerUrl,
            ServerUrlAllowed: serverPolicy.ServerUrlAllowed,
            ServerUrlLockedByManagedPolicy: serverPolicy.ServerUrlLockedByManagedPolicy,
            TenantOrganizationID: tenantOrgId,
            ManagedPolicyActive: managedPolicyActive,
        };
    }
}

function resolveLockedServerUrl(
    lockedUrl: string | null,
    requestedRaw: string
): ManagedServerUrlPolicyResolution {
    if (!lockedUrl) {
        return {
            EffectiveServerUrl: null,
            ServerUrlAllowed: false,
            ServerUrlLockedByManagedPolicy: true,
        };
    }
    const isAllowed = !requestedRaw || matchesAllowedServerUrl(requestedRaw, lockedUrl);
    return {
        EffectiveServerUrl: lockedUrl,
        ServerUrlAllowed: isAllowed,
        ServerUrlLockedByManagedPolicy: true,
    };
}

function resolveAllowedServerUrls(
    rawAllowedList: unknown,
    candidateRaw: string
): ManagedServerUrlPolicyResolution {
    if (!Array.isArray(rawAllowedList)) {
        return {
            EffectiveServerUrl: null,
            ServerUrlAllowed: false,
            ServerUrlLockedByManagedPolicy: false,
        };
    }
    const allowedUrls = rawAllowedList
        .map((u) => sanitizeEffectiveServerUrl(u))
        .filter((u): u is string => u !== null);
    if (allowedUrls.length === 0) {
        return {
            EffectiveServerUrl: null,
            ServerUrlAllowed: false,
            ServerUrlLockedByManagedPolicy: false,
        };
    }
    if (candidateRaw && allowedUrls.some((entry) => matchesAllowedServerUrl(candidateRaw, entry))) {
        return {
            EffectiveServerUrl: sanitizeEffectiveServerUrl(candidateRaw),
            ServerUrlAllowed: true,
            ServerUrlLockedByManagedPolicy: false,
        };
    }
    return {
        EffectiveServerUrl: allowedUrls[0],
        ServerUrlAllowed: !candidateRaw,
        ServerUrlLockedByManagedPolicy: false,
    };
}

function resolveExposurePolicy(
    input: ControlPolicyCascadeInput,
    managed: EnterpriseManagedPolicy | null
): { EffectiveExposure: ControlExposureLevel; ExposureLocked: boolean; HasCeiling: boolean } {
    const hasUserExposure = input.UserRequestedExposure !== undefined && input.UserRequestedExposure !== null;
    const hasBrandExposure = input.BrandDefaultExposure !== undefined && input.BrandDefaultExposure !== null;
    const requestedExposure: ControlExposureLevel = hasUserExposure
        ? ControlPolicyCascade.NormalizeExposure(input.UserRequestedExposure, 'none')
        : hasBrandExposure
          ? ControlPolicyCascade.NormalizeExposure(input.BrandDefaultExposure, 'none')
          : 'pixels';
    const hasCeiling = managed?.LockedExposureCeiling !== undefined && managed.LockedExposureCeiling !== null;
    const ceiling: ControlExposureLevel | null = hasCeiling
        ? ControlPolicyCascade.NormalizeExposure(managed!.LockedExposureCeiling, 'none')
        : null;
    const effective = ControlPolicyCascade.ClampExposureToCeiling(requestedExposure, ceiling);
    const locked =
        ceiling !== null &&
        (EXPOSURE_RANK[effective] < EXPOSURE_RANK[requestedExposure] ||
            ceiling === 'none' ||
            ceiling === 'state');
    return { EffectiveExposure: effective, ExposureLocked: locked, HasCeiling: hasCeiling };
}

function resolveSupportPermissionPolicy(
    input: ControlPolicyCascadeInput,
    managed: EnterpriseManagedPolicy | null
): {
    EffectiveLevel: SupportPermissionLevel;
    Ceiling: SupportPermissionLevel | null;
    LockedByPolicy: boolean;
    DesktopPermitted: boolean;
} {
    const desktopExplicitlyBlocked = input.IsDesktopControl === true && managed?.AllowDesktopControl === false;
    const hasSupportCeiling =
        managed?.LockedSupportPermissionCeiling !== undefined &&
        managed.LockedSupportPermissionCeiling !== null;

    let ceiling: SupportPermissionLevel | null = hasSupportCeiling
        ? SupportPermissionLadder.NormalizeLevel(managed!.LockedSupportPermissionCeiling, 'Disabled')
        : null;
    if (desktopExplicitlyBlocked) {
        ceiling = 'Disabled';
    }

    const defaultLevel: SupportPermissionLevel | undefined = input.IsDesktopControl
        ? (input.BrandDefaultSupportPermission ?? 'Disabled')
        : input.BrandDefaultSupportPermission;
    const resolution = SupportPermissionLadder.Resolve({
        BrandDefaultLevel: defaultLevel,
        UserRequestedLevel: input.UserRequestedSupportPermission,
        EnterpriseCeiling: ceiling,
    });

    const desktopPermitted = !desktopExplicitlyBlocked && ceiling !== 'Disabled';
    return {
        EffectiveLevel: resolution.EffectiveLevel,
        Ceiling: ceiling,
        LockedByPolicy: hasSupportCeiling || desktopExplicitlyBlocked,
        DesktopPermitted: desktopPermitted,
    };
}
