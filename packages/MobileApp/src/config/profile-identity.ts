/**
 * @fileoverview Zero-leak white-label identity formatters for the Profile screen.
 *
 * Eliminates hardcoded `'MJ User'`, `'MJ'` initials, and raw `Env.graphqlUrl` leaks
 * in favor of the active hydrated brand display name and workspace server URL.
 */

import { DEFAULT_MOBILE_BRAND_DISPLAY_NAME } from '@/brand/runtime-brand-hydration';

/** Minimal user profile shape read from `Metadata.CurrentUser`. */
export interface ProfileIdentityUser {
    readonly Name?: string | null;
    readonly FirstName?: string | null;
    readonly LastName?: string | null;
}

function cleanBrandName(brandDisplayName?: string | null): string {
    const trimmed = typeof brandDisplayName === 'string' ? brandDisplayName.trim() : '';
    return trimmed.length > 0 ? trimmed : DEFAULT_MOBILE_BRAND_DISPLAY_NAME;
}

/**
 * Resolves the displayed user name for Profile, falling back to `<BrandDisplayName> User`
 * instead of a hardcoded `'MJ User'`.
 */
export function ResolveProfileDisplayName(
    user: ProfileIdentityUser | null | undefined,
    brandDisplayName?: string | null,
): string {
    const explicit = user?.Name?.trim();
    if (explicit) return explicit;
    const joined = [user?.FirstName?.trim(), user?.LastName?.trim()].filter(Boolean).join(' ');
    if (joined) return joined;
    return `${cleanBrandName(brandDisplayName)} User`;
}

/**
 * Derives 1–2 uppercase avatar initials from the signed-in user or the active white-label
 * brand display name (never hardcoding `'MJ'`).
 */
export function ResolveProfileInitials(
    user: ProfileIdentityUser | null | undefined,
    brandDisplayName?: string | null,
): string {
    const f = user?.FirstName?.trim().charAt(0) ?? '';
    const l = user?.LastName?.trim().charAt(0) ?? '';
    if (f || l) return (f + l).toUpperCase();

    const fromUser = (user?.Name ?? '').trim();
    if (fromUser) {
        const parts = fromUser.split(/\s+/).filter(Boolean);
        if (parts.length >= 2) {
            return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
        }
        return fromUser.charAt(0).toUpperCase();
    }

    const brand = cleanBrandName(brandDisplayName);
    const words = brand.split(/[\s—-]+/).filter((w) => /[A-Za-z0-9]/.test(w));
    if (words.length >= 2) {
        return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
    }
    return brand.charAt(0).toUpperCase() || 'U';
}

/** Resolves the active workspace server URL for Profile, preferring runtime-hydrated URL over static env. */
export function ResolveActiveWorkspaceUrl(
    activeServerUrl?: string | null,
    fallbackGraphqlUrl?: string | null,
): string {
    const active = typeof activeServerUrl === 'string' ? activeServerUrl.trim() : '';
    if (active) return active;
    const fallback = typeof fallbackGraphqlUrl === 'string' ? fallbackGraphqlUrl.trim() : '';
    return fallback || 'Not connected';
}
