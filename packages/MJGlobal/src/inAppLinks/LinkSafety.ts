/**
 * @fileoverview Shared safety predicates for in-app link identifiers (entity names, app names /
 * IDs, nav items, record keys). Dependency-free so every in-app link module — the App Navigation
 * validator, the record serializer and the unified token parser — enforces ONE scheme policy.
 *
 * @module @memberjunction/global
 */

const UNSAFE_LINK_SCHEME_PATTERN = /^(?:javascript|data|vbscript|file):/i;

/**
 * Returns true when `value` begins with a script-capable or local URL scheme (`javascript:`,
 * `data:`, `vbscript:`, `file:`). Embedded ASCII whitespace / control characters are collapsed
 * first, because browsers ignore them inside a scheme (`java\tscript:`, `java script:`).
 */
export function HasUnsafeLinkScheme(value: string | null | undefined): boolean {
    if (!value) {
        return false;
    }
    const collapsed = value.replace(/[\u0000-\u0020\u007f]+/g, '');
    return UNSAFE_LINK_SCHEME_PATTERN.test(collapsed);
}

/** Returns true when `value` contains ASCII control characters (0x00–0x1F or 0x7F). */
export function HasControlCharacters(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return true;
        }
    }
    return false;
}

/**
 * Returns true when `value` is safe to use as an in-app link identifier: non-empty after
 * trimming, free of control characters and of script-capable / local URL schemes.
 */
export function IsSafeInAppLinkIdentifier(value: string | null | undefined): boolean {
    if (typeof value !== 'string') {
        return false;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 && !HasControlCharacters(trimmed) && !HasUnsafeLinkScheme(trimmed);
}
