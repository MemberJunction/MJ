/**
 * @fileoverview Shared Chrome/WebExtension Manifest V3 match-pattern parser and Decision D3
 * `public-cws` host/origin sanitizer consumed by both `@memberjunction/native-brand-builder`
 * and `@memberjunction/browser-extension-builder`.
 *
 * @module @memberjunction/native-brand-builder
 */

const STRICT_MATCH_PATTERN_REGEX =
    /^(\*|https?):\/\/(\[[^\]]+\]|[^/:?#\s@]+)(?::(\d+|\*))?(\/[^\s#]*)$/;
const CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001f\u007f\s]/;
const DNS_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4_DOTTED_NUMERIC_REGEX = /^\d+(?:\.\d+)*$/;
const IPV4_STRICT_REGEX = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV4_LOOPBACK_REGEX = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_BRACKETED_REGEX = /^\[[0-9a-fA-F:]+]$/;
const PORT_NUMBER_REGEX = /^[1-9]\d{0,4}$/;
const UNIVERSAL_WILDCARD_HOST_REGEX = /^\*(?:\.\*)*$/;
const MAX_DNS_HOSTNAME_LENGTH = 253; // RFC 1035 maximum FQDN hostname length
const MAX_TCP_PORT = 65535; // RFC 793 maximum 16-bit TCP port number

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

/** Options for {@link AssertValidExternallyConnectableMatches}. */
export interface ValidateExternallyConnectableOptions {
    /**
     * When `true`, allows broad wildcard hosts (`<all_urls>` or wildcard host origins) while still
     * enforcing strict match-pattern syntax and rejecting single-label TLD wildcards (`*.com`).
     * Defaults to `false` (strict Decision D3 `public-cws` enforcement).
     */
    readonly AllowBroadPatterns?: boolean;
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

function isValidDnsHostname(host: string): boolean {
    if (!host || host.length > MAX_DNS_HOSTNAME_LENGTH) {
        return false;
    }
    if (IPV4_DOTTED_NUMERIC_REGEX.test(host)) {
        return IPV4_STRICT_REGEX.test(host);
    }
    const labels = host.split('.');
    return labels.every((label) => DNS_LABEL_REGEX.test(label));
}

function isValidMatchPatternHost(host: string): boolean {
    if (!host) {
        return false;
    }
    if (host === '*') {
        return true;
    }
    if (host.startsWith('[')) {
        return IPV6_BRACKETED_REGEX.test(host) && host.includes(':');
    }
    if (host.startsWith('*.')) {
        const suffix = host.slice(2);
        return !suffix.includes('*') && isValidDnsHostname(suffix);
    }
    if (host.includes('*')) {
        return false;
    }
    return isValidDnsHostname(host);
}

function isValidMatchPatternPort(port: string | undefined): boolean {
    if (port === undefined || port === '' || port === '*') {
        return true;
    }
    if (!PORT_NUMBER_REGEX.test(port)) {
        return false;
    }
    return Number(port) <= MAX_TCP_PORT;
}

/**
 * Strictly parses a Chrome/WebExtension MV3 web match pattern (`<all_urls>` or
 * `(*|http|https)://<host>[:<port>]/<path>` with a required leading `/` path).
 *
 * Returns `null` for any malformed, scheme-less, path-less, or unsupported-scheme input.
 */
export function ParseExtensionMatchPattern(rawPattern: string): ParsedExtensionMatchPattern | null {
    const trimmed = rawPattern.trim();
    if (!trimmed || CONTROL_OR_WHITESPACE_REGEX.test(trimmed)) {
        return null;
    }
    if (trimmed === '<all_urls>') {
        return {
            Raw: trimmed,
            IsAllUrls: true,
            Scheme: '*',
            Host: '*',
            Port: '*',
            Path: '/*',
        };
    }

    const match = STRICT_MATCH_PATTERN_REGEX.exec(trimmed);
    if (!match) {
        return null;
    }

    const scheme = match[1].toLowerCase();
    const host = match[2].toLowerCase();
    const port = match[3] ?? '';
    const pathPart = match[4] ?? '';

    if (!isValidMatchPatternHost(host) || !isValidMatchPatternPort(match[3]) || !pathPart.startsWith('/')) {
        return null;
    }

    return {
        Raw: trimmed,
        IsAllUrls: false,
        Scheme: scheme,
        Host: host,
        Port: port,
        Path: pathPart,
    };
}

/**
 * Returns `true` when `rawPattern` is a strictly valid Chrome MV3 web match pattern
 * (`<all_urls>` or `(*|http|https)://<host>[:<port>]/<path>` with a required path).
 */
export function IsValidExtensionMatchPattern(rawPattern: string): boolean {
    return ParseExtensionMatchPattern(rawPattern) !== null;
}

/**
 * Validates that `rawPattern` is a strictly valid Chrome MV3 web match pattern and returns the
 * trimmed pattern, throwing an actionable error when malformed.
 */
export function AssertValidExtensionMatchPattern(
    rawPattern: string,
    fieldName = 'match pattern'
): string {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed) {
        throw new Error(
            `Invalid ${fieldName} "${rawPattern}": must be "<all_urls>" or a valid Chrome MV3 match pattern "(*|http|https)://<host>[:<port>]/<path>" with an explicit path (e.g. "https://portal.example.com/*").`
        );
    }
    return parsed.Raw;
}

/**
 * Returns `true` when `rawPattern` uses a single-label wildcard host such as `*.com`, `*.org`,
 * or `*.localhost` (forbidden by Chrome in `externally_connectable.matches` and overly broad in
 * public Chrome Web Store host permissions).
 */
export function IsSingleLabelWildcardMatchPattern(rawPattern: string): boolean {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed || parsed.IsAllUrls || !parsed.Host.startsWith('*.')) {
        return false;
    }
    const suffix = parsed.Host.slice(2).replace(/\.+$/, '');
    return suffix.length > 0 && !suffix.includes('.');
}

/**
 * Returns `true` when `rawPattern` is syntactically valid for `externally_connectable.matches`
 * (strict MV3 match pattern AND not a single-label wildcard such as `https://*.com/*`).
 */
export function IsValidExternallyConnectableMatchPattern(rawPattern: string): boolean {
    return IsValidExtensionMatchPattern(rawPattern) && !IsSingleLabelWildcardMatchPattern(rawPattern);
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
 * `127.x.y.z`, `[::1]`, or `0.0.0.0`) under ANY supported scheme (including wildcard-scheme
 * localhost patterns).
 */
export function IsLoopbackMatchPattern(rawPattern: string): boolean {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed || parsed.IsAllUrls) {
        return false;
    }
    return isLoopbackHost(parsed.Host);
}

/**
 * Returns `true` when `rawPattern` grants broad all-sites or TLD-wide access (`<all_urls>`,
 * wildcard host `*`, or single-label wildcard host such as `*.com` regardless of scheme/port/path).
 */
export function IsBroadHostMatchPattern(rawPattern: string): boolean {
    const parsed = ParseExtensionMatchPattern(rawPattern);
    if (!parsed) {
        return false;
    }
    if (parsed.IsAllUrls) {
        return true;
    }
    return UNIVERSAL_WILDCARD_HOST_REGEX.test(parsed.Host) || IsSingleLabelWildcardMatchPattern(rawPattern);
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
 * Validates every entry as a strict MV3 match pattern, deduplicates, and removes all loopback
 * patterns (any scheme) from a match-pattern list. Throws on unparseable patterns so malformed
 * loopback entries (e.g. `localhost:4200/*`) can never bypass the filter.
 */
export function FilterLoopbackMatchPatterns(
    patterns: readonly string[],
    fieldName = 'match pattern'
): string[] {
    const validated = patterns.map((pattern) => AssertValidExtensionMatchPattern(pattern, fieldName));
    return dedupeTrimmed(validated).filter((pattern) => !IsLoopbackMatchPattern(pattern));
}

/**
 * Validates `externally_connectable.matches` patterns:
 * - Always rejects malformed/unparseable match patterns (missing scheme, missing path, invalid host/port).
 * - Always rejects single-label wildcard patterns such as `https://*.com/*` (invalid in Chrome MV3 `externally_connectable`).
 * - Unless `options.AllowBroadPatterns === true`, rejects broad wildcard patterns (`<all_urls>` or wildcard host origins).
 */
export function AssertValidExternallyConnectableMatches(
    patterns: readonly string[],
    options?: ValidateExternallyConnectableOptions
): void {
    const validated = dedupeTrimmed(
        patterns.map((pattern) =>
            AssertValidExtensionMatchPattern(pattern, 'externally_connectable.matches')
        )
    );
    const singleLabelWildcards = validated.filter((pattern) =>
        IsSingleLabelWildcardMatchPattern(pattern)
    );
    if (singleLabelWildcards.length > 0) {
        throw new Error(
            `externally_connectable.matches cannot contain single-label wildcard patterns (${singleLabelWildcards.join(', ')}). Specify at least a second-level domain (e.g. "https://*.example.com/*" or "https://portal.example.com/*").`
        );
    }
    if (options?.AllowBroadPatterns) {
        return;
    }
    const broadOffenders = validated.filter((pattern) => IsBroadHostMatchPattern(pattern));
    if (broadOffenders.length > 0) {
        throw new Error(
            `externally_connectable.matches cannot contain broad wildcard patterns (${broadOffenders.join(', ')}) when distributionFlavor is "public-cws" (Decision D3). Restrict externally_connectable.matches to explicit portal origins (e.g. "https://portal.example.com/*").`
        );
    }
}

/**
 * Throws an actionable error when `externally_connectable.matches` contains any malformed pattern,
 * single-label wildcard (e.g. `https://*.com/*`), or broad wildcard pattern (`<all_urls>` or
 * wildcard host origins) in a Decision D3 `public-cws` build.
 *
 * The generated service worker authorizes external senders against `externally_connectable.matches`,
 * so broad patterns would allow arbitrary websites to send session-handoff commands.
 */
export function AssertNoBroadExternallyConnectableMatches(patterns: readonly string[]): void {
    AssertValidExternallyConnectableMatches(patterns, { AllowBroadPatterns: false });
}

/**
 * Resolves `host_permissions` and `optional_host_permissions` under Decision D3 `public-cws` rules:
 * - Strictly validates every pattern and rejects malformed/unparseable entries (so scheme-less
 *   loopback entries like `localhost:4200/*` or invalid strings like `notapattern` fail closed).
 * - Strips all loopback patterns under any scheme (`http`, `https`, `*`).
 * - Keeps narrow explicit host patterns in `host_permissions` (or `FallbackHostPermissions` when empty).
 * - Moves all broad patterns (`<all_urls>`, wildcard host `*`, or single-label wildcards like `*.com`)
 *   out of `host_permissions` into `optional_host_permissions`.
 */
export function ResolvePublicCwsHostPermissions(
    options: ResolvePublicCwsHostPermissionsOptions
): ResolvedPublicCwsHostPermissions {
    const narrowHosts: string[] = [];
    const movedBroadHosts: string[] = [];

    for (const rawPattern of options.HostPermissions) {
        const validated = AssertValidExtensionMatchPattern(rawPattern, 'host_permissions');
        if (IsLoopbackMatchPattern(validated)) {
            continue;
        }
        if (IsBroadHostMatchPattern(validated)) {
            movedBroadHosts.push(NormalizeBroadHostPatternForPublicCws(validated));
        } else {
            narrowHosts.push(validated);
        }
    }

    const fallbackHosts = (options.FallbackHostPermissions ?? [])
        .map((pattern) => AssertValidExtensionMatchPattern(pattern, 'host_permissions fallback'))
        .filter((pattern) => !IsLoopbackMatchPattern(pattern) && !IsBroadHostMatchPattern(pattern));

    const hostPermissions = dedupeTrimmed(narrowHosts.length > 0 ? narrowHosts : fallbackHosts);

    const declaredOptional = (options.OptionalHostPermissions ?? [])
        .map((pattern) => AssertValidExtensionMatchPattern(pattern, 'optional_host_permissions'))
        .filter((pattern) => !IsLoopbackMatchPattern(pattern))
        .map((pattern) =>
            IsBroadHostMatchPattern(pattern) ? NormalizeBroadHostPatternForPublicCws(pattern) : pattern
        );

    const mergedOptional = dedupeTrimmed([...declaredOptional, ...movedBroadHosts]);
    const defaultOptional = (options.DefaultOptionalHostsWhenEmpty ?? []).map((pattern) =>
        AssertValidExtensionMatchPattern(pattern, 'optional_host_permissions default')
    );
    const finalOptional =
        mergedOptional.length > 0
            ? mergedOptional
            : defaultOptional.length > 0
              ? dedupeTrimmed(defaultOptional)
              : undefined;

    return {
        HostPermissions: hostPermissions,
        ...(finalOptional && finalOptional.length > 0
            ? { OptionalHostPermissions: finalOptional }
            : {}),
    };
}
