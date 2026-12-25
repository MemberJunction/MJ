/**
 * @fileoverview Shared Chrome/WebExtension Manifest V3 match-pattern parser and Decision D3
 * `public-cws` host/origin sanitizer consumed by both `@memberjunction/native-brand-builder`
 * and `@memberjunction/browser-extension-builder`.
 *
 * @module @memberjunction/native-brand-builder
 */

const MATCH_PATTERN_PARTS_REGEX =
    /^([a-z][a-z0-9+.-]*|\*):\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+|\*))?(\/.*)?$/i;
const IPV4_LOOPBACK_REGEX = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const UNIVERSAL_WILDCARD_HOST_REGEX = /^\*(?:\.\*)*$/;

/** Parsed representation of a WebExtension MV3 match pattern. */
export interface ParsedExtensionMatchPattern {
    readonly Raw: string;
    readonly IsAllUrls: boolean;
    readonly Scheme: string;
    readonly Host: string;
    readonly Port: string;
    readonly Path: string;
}

/** Input options for {@link ResolvePublicCwsHostPermissions}. */
export interface ResolvePublicCwsHostPermissionsOptions {
    /** Raw declared `host_permissions` match patterns. */
    readonly HostPermissions: readonly string[];
    /** Raw declared `optional_host_permissions` match patterns. */
    readonly OptionalHostPermissions?: readonly string[];
    /** Optional fallback portal/origin patterns used when no explicit narrow hosts remain. */
    readonly FallbackHostPermissions?: readonly string[];
    /** Optional default `optional_host_permissions` applied when neither explicit nor moved broad hosts exist. */
    readonly DefaultOptionalHostsWhenEmpty?: readonly string[];
}

/** Resolved `host_permissions` and `optional_host_permissions` for Decision D3 `public-cws` builds. */
export interface ResolvedPublicCwsHostPermissions {
    readonly HostPermissions: string[];
    readonly OptionalHostPermissions?: string[];
}

function dedupeTrimmed(values: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values) {
        const trimmed = value.trim();
        if (trimmed.length > 0 && !seen.has(trimmed)) {
            seen.add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Parses a Chrome/WebExtension match pattern (`<all_urls>` or `<scheme>://<host>[:<port>][/<path>]`)
 * into normalized lowercase scheme, host, port, and path components.
 */
export function ParseExtensionMatchPattern(rawPattern: string): ParsedExtensionMatchPattern | null {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.toLowerCase() === '<all_urls>') {
        return {
            Raw: trimmed,
            IsAllUrls: true,
            Scheme: '*',
            Host: '*',
            Port: '*',
            Path: '/*',
        };
    }

    const match = MATCH_PATTERN_PARTS_REGEX.exec(trimmed);
    if (match) {
        return {
            Raw: trimmed,
            IsAllUrls: false,
            Scheme: match[1].toLowerCase(),
            Host: match[2].toLowerCase(),
            Port: match[3] ?? '',
            Path: match[4] ?? '',
        };
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.hostname) {
            return {
                Raw: trimmed,
                IsAllUrls: false,
                Scheme: parsed.protocol.replace(/:$/, '').toLowerCase(),
                Host: parsed.hostname.toLowerCase(),
                Port: parsed.port,
                Path: `${parsed.pathname}${parsed.search}`,
            };
        }
    } catch {
        // Not a valid match pattern or URL
    }
    return null;
}

function isLoopbackHost(rawHost: string): boolean {
    const host = rawHost.trim().toLowerCase().replace(/\.+$/, '');
    if (!host) {
        return false;
    }
    if (host === 'localhost' || host.endsWith('.localhost')) {
        return true;
    }
    if (host === '127.0.0.1' || IPV4_LOOPBACK_REGEX.test(host) || host === '0.0.0.0') {
        return true;
    }
    return host === '[::1]' || host === '::1' || host === '[0:0:0:0:0:0:0:1]';
}

/**
 * Returns `true` when `rawPattern` targets a loopback host (`localhost`, `*.localhost`,
 * `127.x.y.z`, `[::1]`, or `0.0.0.0`) under ANY scheme (including wildcard-scheme localhost patterns).
 */
export function IsLoopbackMatchPattern(rawPattern: string): boolean {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed || parsed.IsAllUrls) {
        return false;
    }
    return isLoopbackHost(parsed.Host);
}

/**
 * Returns `true` when `rawPattern` grants broad all-sites access (`<all_urls>` or wildcard host `*`
 * regardless of scheme, port, or path).
 */
export function IsBroadHostMatchPattern(rawPattern: string): boolean {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed) {
        return false;
    }
    if (parsed.IsAllUrls) {
        return true;
    }
    return UNIVERSAL_WILDCARD_HOST_REGEX.test(parsed.Host);
}

/**
 * Normalizes a broad host pattern (`<all_urls>` or wildcard host under any scheme/port/path)
 * into a canonical `optional_host_permissions` pattern for public store builds.
 */
export function NormalizeBroadHostPatternForPublicCws(rawPattern: string): string {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed) {
        return rawPattern.trim();
    }
    if (parsed.IsAllUrls || parsed.Scheme === '*' || parsed.Scheme === 'https') {
        return 'https://*/*';
    }
    if (parsed.Scheme === 'http') {
        return 'http://*/*';
    }
    return 'https://*/*';
}

/**
 * Trims, deduplicates, and removes all loopback patterns (any scheme) from a match-pattern list.
 */
export function FilterLoopbackMatchPatterns(patterns: readonly string[]): string[] {
    return dedupeTrimmed(patterns).filter((pattern) => !IsLoopbackMatchPattern(pattern));
}

/**
 * Throws an actionable error when `externally_connectable.matches` contains any broad wildcard
 * pattern (matched by {@link IsBroadHostMatchPattern}, such as `<all_urls>` or wildcard host origins)
 * in a Decision D3 `public-cws` build.
 *
 * The generated service worker authorizes external senders against `externally_connectable.matches`,
 * so broad patterns would allow arbitrary websites to send session-handoff commands.
 */
export function AssertNoBroadExternallyConnectableMatches(patterns: readonly string[]): void {
    const offenders = dedupeTrimmed(patterns).filter((pattern) => IsBroadHostMatchPattern(pattern));
    if (offenders.length > 0) {
        throw new Error(
            `externally_connectable.matches cannot contain broad wildcard patterns (${offenders.join(', ')}) when distributionFlavor is "public-cws" (Decision D3). Restrict externally_connectable.matches to explicit portal origins (e.g. "https://portal.example.com/*").`
        );
    }
}

/**
 * Resolves `host_permissions` and `optional_host_permissions` under Decision D3 `public-cws` rules:
 * - Strips all loopback patterns under any scheme (`http`, `https`, `*`, etc.).
 * - Keeps narrow explicit host patterns in `host_permissions` (or `FallbackHostPermissions` when empty).
 * - Moves all broad patterns (`<all_urls>` or wildcard host with any port/path) out of `host_permissions`
 *   into `optional_host_permissions` (normalizing `<all_urls>`, wildcard-scheme, and https wildcards to HTTPS wildcard origins).
 */
export function ResolvePublicCwsHostPermissions(
    options: ResolvePublicCwsHostPermissionsOptions
): ResolvedPublicCwsHostPermissions {
    const narrowHosts: string[] = [];
    const movedBroadHosts: string[] = [];

    for (const rawPattern of options.HostPermissions) {
        const trimmed = rawPattern.trim();
        if (!trimmed || IsLoopbackMatchPattern(trimmed)) {
            continue;
        }
        if (IsBroadHostMatchPattern(trimmed)) {
            movedBroadHosts.push(NormalizeBroadHostPatternForPublicCws(trimmed));
        } else {
            narrowHosts.push(trimmed);
        }
    }

    const fallbackHosts = (options.FallbackHostPermissions ?? [])
        .map((pattern) => pattern.trim())
        .filter((pattern) => pattern.length > 0 && !IsLoopbackMatchPattern(pattern) && !IsBroadHostMatchPattern(pattern));

    const hostPermissions = dedupeTrimmed(narrowHosts.length > 0 ? narrowHosts : fallbackHosts);

    const declaredOptional = (options.OptionalHostPermissions ?? [])
        .map((pattern) => pattern.trim())
        .filter((pattern) => pattern.length > 0 && !IsLoopbackMatchPattern(pattern))
        .map((pattern) =>
            IsBroadHostMatchPattern(pattern) ? NormalizeBroadHostPatternForPublicCws(pattern) : pattern
        );

    const mergedOptional = dedupeTrimmed([...declaredOptional, ...movedBroadHosts]);
    const finalOptional =
        mergedOptional.length > 0
            ? mergedOptional
            : options.DefaultOptionalHostsWhenEmpty && options.DefaultOptionalHostsWhenEmpty.length > 0
              ? dedupeTrimmed(options.DefaultOptionalHostsWhenEmpty)
              : undefined;

    return {
        HostPermissions: hostPermissions,
        ...(finalOptional && finalOptional.length > 0
            ? { OptionalHostPermissions: finalOptional }
            : {}),
    };
}
