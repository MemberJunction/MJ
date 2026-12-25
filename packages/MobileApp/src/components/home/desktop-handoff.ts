/**
 * @fileoverview Pure Desktop Explorer handoff URL resolver for Mobile Home's
 * "Continue on Desktop" banner.
 *
 * Ensures Tier 1 server switches never open the original brand's Explorer URL for a
 * different workspace and avoids blindly linking to a raw MJAPI GraphQL root URL.
 */

import { AreSameMobileServerEndpoints } from '@/brand/runtime-brand-hydration';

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
    /** Explicit Explorer web URL from `BrandManifest.api.explorerUrl` (valid only on the stamped default server). */
    readonly BrandExplorerUrl?: string | null;
    /** Workspace-provided Explorer web URL hydrated from the active server's `/auth/login-screen`. */
    readonly WorkspaceExplorerUrl?: string | null;
    /** Stamped default server URL (`BrandManifest.api.defaultServerUrl`) for comparing against `ActiveServerUrl`. */
    readonly StampedDefaultServerUrl?: string | null;
    /** Active workspace MJAPI server URL. */
    readonly ActiveServerUrl?: string | null;
    /** Explicit flag indicating Tier 1 runtime server switching moved away from the stamped default server. */
    readonly HasSwitchedServer?: boolean;
    /** Optional deep-link path inside Desktop Explorer (e.g. `'/app/DataExplorer'`). */
    readonly DeepLinkPath?: string | null;
}

/**
 * Resolves a validated `https://` (or loopback `http://`) Desktop Explorer handoff URL.
 *
 * Precedence:
 *  1. `WorkspaceExplorerUrl` published by the currently active workspace
 *  2. `BrandExplorerUrl` from the stamped brand manifest — ONLY while the active server
 *     matches the stamped default server (never reused across a Tier 1 workspace switch)
 *  3. `null` (banner hides cleanly rather than pointing at a raw MJAPI endpoint or wrong brand)
 */
export function ResolveDesktopExplorerUrl(params: ResolveDesktopExplorerUrlParams): string | null {
    const workspaceExplorer = sanitizeBaseWebUrl(params.WorkspaceExplorerUrl);
    const stampedExplorer = sanitizeBaseWebUrl(params.BrandExplorerUrl);

    let canUseStampedExplorer = Boolean(stampedExplorer) && params.HasSwitchedServer !== true;
    if (canUseStampedExplorer && params.ActiveServerUrl && params.StampedDefaultServerUrl) {
        canUseStampedExplorer = AreSameMobileServerEndpoints(
            params.ActiveServerUrl,
            params.StampedDefaultServerUrl,
        );
    }

    const base = workspaceExplorer ?? (canUseStampedExplorer ? stampedExplorer : null);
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
