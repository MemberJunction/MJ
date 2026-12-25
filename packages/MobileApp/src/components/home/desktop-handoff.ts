/**
 * @fileoverview Pure Desktop Explorer handoff URL resolver for Mobile Home's
 * "Continue on Desktop" banner.
 */

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function isLoopbackHost(hostname: string): boolean {
    const lower = hostname.toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

function sanitizeBaseWebUrl(raw?: string | null): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        const protocol = parsed.protocol.toLowerCase();
        if (protocol === 'https:' || (protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
            return trimmed.replace(/\/+$/, '');
        }
        return null;
    } catch {
        return null;
    }
}

/** Parameters for {@link ResolveDesktopExplorerUrl}. */
export interface ResolveDesktopExplorerUrlParams {
    /** Explicit Explorer web URL from `BrandManifest.api.explorerUrl` when configured. */
    readonly BrandExplorerUrl?: string | null;
    /** Active workspace MJAPI server URL (fallback origin when `explorerUrl` is absent). */
    readonly ActiveServerUrl?: string | null;
    /** Optional deep-link path inside Desktop Explorer (e.g. `'/app/DataExplorer'`). */
    readonly DeepLinkPath?: string | null;
}

/**
 * Resolves a validated `https://` (or loopback `http://`) Desktop Explorer handoff URL.
 * Strips `/graphql` when deriving from an MJAPI server URL and rejects unsafe schemes.
 */
export function ResolveDesktopExplorerUrl(params: ResolveDesktopExplorerUrlParams): string | null {
    const explicit = sanitizeBaseWebUrl(params.BrandExplorerUrl);
    const serverDerived = (() => {
        const raw = sanitizeBaseWebUrl(params.ActiveServerUrl);
        if (!raw) return null;
        return raw.toLowerCase().endsWith('/graphql')
            ? raw.slice(0, -'/graphql'.length).replace(/\/+$/, '')
            : raw;
    })();
    const base = explicit ?? serverDerived;
    if (!base) {
        return null;
    }

    const rawPath = params.DeepLinkPath?.trim() ?? '';
    if (!rawPath || CONTROL_CHARS_RE.test(rawPath) || rawPath.includes('..')) {
        return base;
    }
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    return `${base}${normalizedPath}`;
}
