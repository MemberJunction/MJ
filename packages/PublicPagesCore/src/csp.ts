/**
 * @fileoverview Per-request CSP nonce generation and strict page Content-Security-Policy building.
 * @module @memberjunction/public-pages-core
 */

/** Bytes of entropy in a generated nonce. */
export const CSP_NONCE_BYTES = 16; // CSP3 §7.1 recommends at least 128 bits of nonce entropy

/** Base64 (standard or URL-safe) nonce of 16–128 characters. */
const NONCE_PATTERN = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;

/** Allowed island/frame origins: `https://host[:port]`, plus `http://localhost` for local dev. */
const ORIGIN_PATTERN = /^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)$/;

/** Generates a fresh base64 nonce from the platform CSPRNG (Web Crypto; Node 20+ and browsers). */
export function GenerateCspNonce(): string {
    const bytes = new Uint8Array(CSP_NONCE_BYTES);
    globalThis.crypto.getRandomValues(bytes);
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}

/** True when the nonce is a syntactically valid base64 token (never contains quotes or spaces). */
export function IsValidCspNonce(nonce: string | null | undefined): nonce is string {
    return typeof nonce === 'string' && NONCE_PATTERN.test(nonce);
}

/** Normalizes an origin allowlist entry (`https://x.example.com/path` → `https://x.example.com`); null when unsafe. */
export function NormalizeCspOrigin(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    try {
        const url = new URL(raw.trim());
        const origin = url.origin.toLowerCase();
        return ORIGIN_PATTERN.test(origin) ? origin : null;
    } catch {
        return null;
    }
}

/** Filters an origin list down to unique, normalized, safe origins. */
export function NormalizeCspOrigins(origins: readonly string[] | null | undefined): string[] {
    const out = new Set<string>();
    for (const origin of origins ?? []) {
        const normalized = NormalizeCspOrigin(origin);
        if (normalized) out.add(normalized);
    }
    return Array.from(out);
}

/** Input to {@link BuildPageCspHeader}. */
export interface PageCspOptions {
    /** Per-request nonce (must pass {@link IsValidCspNonce}). */
    Nonce: string;
    /** `frame-ancestors` sources; empty/undefined → `'none'`. Accepts `'self'` and safe origins. */
    FrameAncestors?: readonly string[];
    /** Origins allowed to serve island modules, frames, and form/connect targets. */
    AllowedIslandOrigins?: readonly string[];
    /** Extra image origins (CDNs). `https:` images are already allowed. */
    ImageOrigins?: readonly string[];
    /** Extra `connect-src` origins (for example a separate beacon host). */
    ConnectOrigins?: readonly string[];
    /** When true (pages with embed/widget islands), allows same-origin iframes via `frame-src 'self'`. */
    AllowSameOriginFrames?: boolean;
}

function buildFrameAncestors(sources: readonly string[] | undefined): string {
    const tokens = new Set<string>();
    for (const source of sources ?? []) {
        const trimmed = source.trim();
        if (trimmed === "'self'") tokens.add("'self'");
        else if (trimmed === "'none'") return "'none'";
        else {
            const origin = NormalizeCspOrigin(trimmed);
            if (origin) tokens.add(origin);
        }
    }
    return tokens.size > 0 ? Array.from(tokens).join(' ') : "'none'";
}

/**
 * Builds the strict page CSP: `default-src 'none'`, nonce + `'strict-dynamic'` scripts, nonce-only
 * styles, `base-uri 'none'`, `object-src 'none'`, fail-closed `frame-ancestors`, and island origins
 * appended only after validation. Throws when the nonce is malformed (never emits a weak policy).
 */
export function BuildPageCspHeader(options: PageCspOptions): string {
    if (!IsValidCspNonce(options.Nonce)) {
        throw new Error('BuildPageCspHeader requires a valid base64 nonce.');
    }
    const nonce = `'nonce-${options.Nonce}'`;
    const islands = NormalizeCspOrigins(options.AllowedIslandOrigins);
    const images = NormalizeCspOrigins(options.ImageOrigins);
    const connect = NormalizeCspOrigins(options.ConnectOrigins);
    const join = (...parts: Array<string | string[]>): string => parts.flat().filter((p) => p.length > 0).join(' ');
    const directives = [
        "default-src 'none'",
        `script-src ${join(nonce, "'strict-dynamic'", islands)}`,
        `style-src ${nonce}`,
        `img-src ${join("'self'", 'https:', 'data:', images)}`,
        `font-src ${join("'self'", 'https:', 'data:')}`,
        `connect-src ${join("'self'", islands, connect)}`,
        `frame-src ${options.AllowSameOriginFrames ? join("'self'", islands) : islands.length > 0 ? join(islands) : "'none'"}`,
        `form-action ${join("'self'", islands)}`,
        `frame-ancestors ${buildFrameAncestors(options.FrameAncestors)}`,
        "base-uri 'none'",
        "object-src 'none'",
        "manifest-src 'self'",
    ];
    return directives.join('; ');
}
