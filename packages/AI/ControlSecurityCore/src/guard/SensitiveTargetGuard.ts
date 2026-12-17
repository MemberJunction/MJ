/**
 * @fileoverview Zero-Trust `SensitiveTargetGuard` protecting sensitive browser domains,
 * desktop applications (password managers, Keychain Access, macOS SecurityAgent, Windows UAC /
 * Credential UI, Linux polkit/keyrings), banking/auth windows, and password/OTP/credit-card fields.
 *
 * @module @memberjunction/ai-control-security-core
 */

import type {
    SensitiveAccessibilityTreeNode,
    SensitiveFieldDescriptor,
    SensitiveTargetContext,
    SensitiveTargetEvaluation,
} from '../types/control-security-types.js';

/** Sentinel string used to mask redacted password, credit-card, and OTP values. */
export const REDACTED_SENTINEL = '••••••••';

/** Default blocked browser domain patterns enforced when no custom list is supplied. */
export const DEFAULT_BLOCKED_DOMAINS: readonly string[] = Object.freeze([
    '*.1password.com',
    '*.1password.ca',
    '*.1password.eu',
    '*.bitwarden.com',
    '*.lastpass.com',
    '*.dashlane.com',
    '*.keepersecurity.com',
    '*.duosecurity.com',
    '*.bank.*',
]);

/** Default blocked OS desktop application bundle IDs and process name patterns. */
export const DEFAULT_BLOCKED_DESKTOP_APPS: readonly string[] = Object.freeze([
    // Password managers (cross-platform bundle IDs & process names)
    '*1password*',
    'com.1password.*',
    'com.agilebits.*',
    '*bitwarden*',
    'com.bitwarden.*',
    'com.apple.keychainaccess',
    'keychain access',
    'com.apple.passwords',
    '*keepass*',
    '*lastpass*',
    '*dashlane*',
    '*keepersecurity*',
    // macOS security / privilege / authentication dialogs
    'com.apple.securityagent',
    'securityagent',
    'com.apple.authorizationhost',
    'com.apple.localauthentication.*',
    'coreautha',
    // Windows UAC, Credential UI, and secure logon components
    'consent.exe',
    'credentialuibroker.exe',
    'logonui.exe',
    'lockapp.exe',
    'winlogon.exe',
    // Linux privilege & keyring prompts
    'polkit-gnome-authentication-agent*',
    'polkit-kde-authentication-agent*',
    'gcr-prompter',
    'seahorse',
    'gnome-keyring*',
    'kwallet*',
]);

/** Default blocked desktop window title patterns (password vaults, UAC, auth, banking). */
export const DEFAULT_BLOCKED_WINDOW_TITLE_PATTERNS: readonly string[] = Object.freeze([
    '*1password*',
    '*bitwarden*',
    '*keychain access*',
    '*keepass*',
    '*lastpass*',
    '*dashlane*',
    '*user account control*',
    '*windows security*',
    '*authentication required*',
    '*enter password*',
    '*unlock vault*',
    '*master password*',
    '*two-factor authentication*',
    '*multi-factor authentication*',
    '*online banking*',
    '*wire transfer*',
]);

/**
 * Deterministic linear-time ($O(n)$) wildcard matcher (`*` matches any substring)
 * without constructing dynamic regular expressions.
 */
export function MatchWildcardPattern(pattern: string, candidate: string): boolean {
    const pat = pattern.toLowerCase();
    const str = candidate.toLowerCase();
    if (pat === '*') {
        return true;
    }
    const parts = pat.split('*');
    if (parts.length === 1) {
        return str === pat;
    }
    let pos = 0;
    const first = parts[0];
    if (first.length > 0) {
        if (!str.startsWith(first)) {
            return false;
        }
        pos = first.length;
    }
    const last = parts[parts.length - 1];
    const endLimit = last.length > 0 ? str.length - last.length : str.length;
    if (endLimit < pos) {
        return false;
    }
    if (last.length > 0 && !str.endsWith(last)) {
        return false;
    }
    for (let i = 1; i < parts.length - 1; i++) {
        const segment = parts[i];
        if (segment.length === 0) {
            continue;
        }
        const foundIdx = str.indexOf(segment, pos);
        if (foundIdx === -1 || foundIdx + segment.length > endLimit) {
            return false;
        }
        pos = foundIdx + segment.length;
    }
    return true;
}

/**
 * Evaluates a candidate URL against Chrome Manifest V3 `externally_connectable.matches` patterns.
 */
export function MatchesExternallyConnectable(
    rawUrl: string,
    patterns: readonly string[]
): boolean {
    const trimmedUrl = (rawUrl ?? '').trim();
    if (!trimmedUrl || !Array.isArray(patterns) || patterns.length === 0) {
        return false;
    }

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(trimmedUrl);
    } catch {
        return false;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return false;
    }

    const urlScheme = parsedUrl.protocol.slice(0, -1).toLowerCase();
    const urlHost = parsedUrl.hostname.toLowerCase();
    const urlPort = parsedUrl.port;
    const effectiveUrlPort = urlPort || (urlScheme === 'https' ? '443' : '80');
    const urlPathAndQuery = `${parsedUrl.pathname}${parsedUrl.search}`;

    for (const rawPattern of patterns) {
        if (matchesSingleConnectablePattern(rawPattern, urlScheme, urlHost, urlPort, effectiveUrlPort, urlPathAndQuery)) {
            return true;
        }
    }
    return false;
}

function matchesSingleConnectablePattern(
    rawPattern: string,
    urlScheme: string,
    urlHost: string,
    urlPort: string,
    effectiveUrlPort: string,
    urlPathAndQuery: string
): boolean {
    if (typeof rawPattern !== 'string') {
        return false;
    }
    const pattern = rawPattern.trim();
    if (!pattern || pattern === '<all_urls>') {
        return false;
    }
    const match = /^(https?|\*):\/\/([^/:]+)(?::(\d+|\*))?(\/.*)$/i.exec(pattern);
    if (!match) {
        return false;
    }
    const patScheme = match[1].toLowerCase();
    const patHost = match[2].toLowerCase();
    const patPort = match[3] ?? '';
    const patPath = match[4];

    if ((patScheme !== '*' && patScheme !== urlScheme) || patHost === '*') {
        return false;
    }
    if (!matchesConnectableHost(patHost, urlHost)) {
        return false;
    }
    if (!matchesConnectablePort(patPort, urlScheme, urlPort, effectiveUrlPort)) {
        return false;
    }
    return patPath === '/*' || MatchWildcardPattern(patPath, urlPathAndQuery);
}

function matchesConnectableHost(patHost: string, urlHost: string): boolean {
    if (patHost.startsWith('*.')) {
        const suffix = patHost.slice(2);
        if (!suffix || !suffix.includes('.') || suffix.includes('*')) {
            return false;
        }
        return urlHost === suffix || urlHost.endsWith(`.${suffix}`);
    }
    return !patHost.includes('*') && urlHost === patHost;
}

function matchesConnectablePort(
    patPort: string,
    urlScheme: string,
    urlPort: string,
    effectiveUrlPort: string
): boolean {
    if (patPort === '*') {
        return true;
    }
    if (patPort.length > 0) {
        return effectiveUrlPort === patPort;
    }
    if (urlPort.length > 0) {
        const defaultPort = urlScheme === 'https' ? '443' : '80';
        return urlPort === defaultPort;
    }
    return true;
}

/**
 * Returns `true` only when `rawUrl` parses as an absolute `http://` or `https://` URL.
 */
export function IsAllowedNavigationUrlScheme(rawUrl: string): boolean {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) {
        return false;
    }
    try {
        const parsed = new URL(trimmed);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
    } catch {
        return false;
    }
}

/**
 * Options for constructing {@link SensitiveTargetGuard}.
 */
export interface SensitiveTargetGuardOptions {
    /** Additional wildcard browser domain patterns to block. */
    ExtraBlockedDomains?: readonly string[];
    /** Additional desktop app bundle ID / process name wildcards to block. */
    ExtraBlockedDesktopApps?: readonly string[];
    /** Additional desktop window title wildcards to block. */
    ExtraBlockedWindowTitles?: readonly string[];
}

/**
 * Zero-trust guard protecting sensitive browser domains, native OS desktop applications
 * (password managers, Keychain, macOS SecurityAgent, Windows UAC/Credential UI, Linux polkit),
 * banking/auth windows, and password/OTP/credit-card fields.
 */
export class SensitiveTargetGuard {
    private readonly blockedDomains: readonly string[];
    private readonly blockedDesktopApps: readonly string[];
    private readonly blockedWindowTitles: readonly string[];

    public constructor(options: SensitiveTargetGuardOptions = {}) {
        this.blockedDomains = Array.from(
            new Set([...DEFAULT_BLOCKED_DOMAINS, ...(options.ExtraBlockedDomains ?? [])])
        );
        this.blockedDesktopApps = Array.from(
            new Set([...DEFAULT_BLOCKED_DESKTOP_APPS, ...(options.ExtraBlockedDesktopApps ?? [])])
        );
        this.blockedWindowTitles = Array.from(
            new Set([...DEFAULT_BLOCKED_WINDOW_TITLE_PATTERNS, ...(options.ExtraBlockedWindowTitles ?? [])])
        );
    }

    /** Extracts the lowercase hostname from a URL or hostname string. */
    public ExtractHostname(urlOrHostname: string): string {
        const trimmed = (urlOrHostname ?? '').trim().toLowerCase();
        if (!trimmed) {
            return '';
        }
        if (trimmed.includes('://')) {
            try {
                return new URL(trimmed).hostname.toLowerCase();
            } catch {
                return trimmed;
            }
        }
        return trimmed.split('/')[0];
    }

    /**
     * Returns `true` when the given URL or hostname matches a blocked domain or non-`http(s):` scheme.
     */
    public IsDomainBlocked(url: string): boolean {
        const raw = (url ?? '').trim().toLowerCase();
        if (!raw) {
            return true;
        }
        const host = extractValidatedHttpHost(raw);
        if (!host) {
            return true;
        }
        for (const pattern of this.blockedDomains) {
            const cleanPattern = normalizeDomainPattern(pattern);
            if (!cleanPattern) {
                continue;
            }
            if (MatchWildcardPattern(cleanPattern, host)) {
                return true;
            }
            if (cleanPattern.startsWith('*.')) {
                const apexPattern = cleanPattern.slice(2);
                if (apexPattern && MatchWildcardPattern(apexPattern, host)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Checks whether a desktop app bundle ID, process name, or app name matches the blocked list.
     * Returns the matched pattern or `null` if permitted.
     */
    public MatchBlockedDesktopApp(appIdentifier: string | undefined): string | null {
        const normalized = (appIdentifier ?? '').trim().toLowerCase();
        if (!normalized) {
            return null;
        }
        for (const pattern of this.blockedDesktopApps) {
            if (MatchWildcardPattern(pattern, normalized)) {
                return pattern;
            }
        }
        return null;
    }

    /**
     * Checks whether a desktop window title matches blocked sensitive window patterns.
     * Returns the matched pattern or `null` if permitted.
     */
    public MatchBlockedWindowTitle(windowTitle: string | undefined): string | null {
        const normalized = (windowTitle ?? '').trim().toLowerCase();
        if (!normalized) {
            return null;
        }
        for (const pattern of this.blockedWindowTitles) {
            if (MatchWildcardPattern(pattern, normalized)) {
                return pattern;
            }
        }
        return null;
    }

    /**
     * Masks a form field's value to {@link REDACTED_SENTINEL} if it is a password, credit-card (`cc-*`),
     * OTP (`one-time-code`), or secret field.
     */
    public SanitizeFieldValue(field: SensitiveFieldDescriptor & { Value: string }): string {
        if (!field.Value) {
            return field.Value;
        }
        if (this.IsSensitiveFieldDescriptor(field)) {
            return REDACTED_SENTINEL;
        }
        return field.Value;
    }

    /**
     * Checks whether an HTML or OS accessibility field descriptor represents a password,
     * secure text field (`AXSecureTextField`), credit-card, OTP, or secret input.
     */
    public IsSensitiveFieldDescriptor(field: SensitiveFieldDescriptor): boolean {
        if (field.IsPasswordField === true || field.IsSecureTextField === true) {
            return true;
        }
        const inputType = (field.InputType ?? '').trim().toLowerCase();
        if (inputType === 'password') {
            return true;
        }
        const role = (field.Role ?? '').trim().toLowerCase();
        const subrole = (field.Subrole ?? '').trim().toLowerCase();
        if (
            subrole === 'axsecuretextfield' ||
            role === 'axsecuretextfield' ||
            role === 'password-text' ||
            role === 'passwordtext'
        ) {
            return true;
        }
        if (hasSensitiveAutocompleteToken(field.Autocomplete)) {
            return true;
        }
        const combined = [field.Name ?? '', field.Id ?? '', field.AriaLabel ?? '']
            .join(' ')
            .toLowerCase();
        if (
            /\b(password|passcode|passphrase|one[-_\s]?time[-_\s]?code|otp|totp|2fa|mfa[-_\s]?code|cvv|cvc|credit[-_\s]?card|card[-_\s]?number|cc[-_\s]?num|ssn|social[-_\s]?security|client[-_\s]?secret|api[-_\s]?secret|api[-_\s]?key|private[-_\s]?key|recovery[-_\s]?code|secret[-_\s]?key|vault[-_\s]?pin|pin[-_\s]?code)\b/.test(
                combined
            )
        ) {
            return true;
        }
        if (
            /\b(reveal|copy|show)\s+(password|passcode|secret|key|token|pin)\b/.test(combined)
        ) {
            return true;
        }
        const isButtonRole =
            role === 'axbutton' ||
            role === 'button' ||
            role === 'controltype.button' ||
            role === 'push button';
        if (isButtonRole) {
            const label = (field.Name ?? field.AriaLabel ?? '').trim().toLowerCase();
            if (
                label === 'reveal' ||
                label === 'allow' ||
                label === 'always allow' ||
                label === 'allow once' ||
                label === 'grant access' ||
                label === 'authorize'
            ) {
                return true;
            }
        }
        return false;
    }

    /**
     * Recursively redacts sensitive field values in an OS accessibility tree to {@link REDACTED_SENTINEL}
     * and stamps `IsPasswordField: true` on any node matching {@link IsSensitiveFieldDescriptor}.
     */
    public SanitizeAccessibilityTree<T extends SensitiveAccessibilityTreeNode>(node: T): T {
        const isSensitive = this.IsSensitiveFieldDescriptor({
            Role: node.Role,
            Subrole: node.Subrole,
            Name: node.Name,
            AriaLabel: node.Name,
            IsPasswordField: node.IsPasswordField,
        });
        const sanitizedChildren = node.Children
            ? node.Children.map((child) => this.SanitizeAccessibilityTree(child))
            : undefined;
        return {
            ...node,
            ...(isSensitive ? { IsPasswordField: true } : {}),
            ...(node.Value !== undefined
                ? { Value: isSensitive && node.Value.length > 0 ? REDACTED_SENTINEL : node.Value }
                : {}),
            ...(sanitizedChildren ? { Children: sanitizedChildren } : {}),
        };
    }

    /**
     * Detects whether a browser page is presenting an authentication, login, SSO, or MFA screen.
     */
    public DetectAuthOrMfaScreen(signals: {
        Url: string;
        Title: string;
        VisibleText: string;
        HasPasswordInput: boolean;
        HasOtpInput: boolean;
    }): boolean {
        if (signals.HasPasswordInput || signals.HasOtpInput) {
            return true;
        }
        if (isAuthChallengeUrl(signals.Url)) {
            return true;
        }
        const title = (signals.Title ?? '').toLowerCase();
        return /\b(sign in|log in|two-factor authentication|multi-factor authentication|verify your identity|enter verification code)\b/.test(
            title
        );
    }

    /**
     * Evaluates a combined browser + OS desktop target context against all Sensitive-App Guard
     * protections (secure desktop, blocked desktop apps, blocked window titles, blocked domains,
     * and focused password/secure text fields).
     */
    public EvaluateTarget(context: SensitiveTargetContext): SensitiveTargetEvaluation {
        if (context.IsSecureDesktop === true) {
            return {
                Blocked: true,
                Category: 'secure-desktop',
                Reason: 'Blocked: OS secure desktop / privilege elevation prompt is active.',
            };
        }

        const appCandidates = [context.AppBundleId, context.ProcessName, context.AppName];
        for (const candidate of appCandidates) {
            const matched = this.MatchBlockedDesktopApp(candidate);
            if (matched) {
                return {
                    Blocked: true,
                    Category: 'blocked-app',
                    MatchedPattern: matched,
                    Reason: `Blocked: sensitive application "${candidate}" is protected by Sensitive-App Guard.`,
                };
            }
        }

        const matchedTitle = this.MatchBlockedWindowTitle(context.WindowTitle);
        if (matchedTitle) {
            return {
                Blocked: true,
                Category: 'blocked-window-title',
                MatchedPattern: matchedTitle,
                Reason: 'Blocked: active window title matches a sensitive authentication, banking, or credential manager pattern.',
            };
        }

        const urlCandidate = context.Url ?? context.Hostname;
        if (urlCandidate && this.IsDomainBlocked(urlCandidate)) {
            return {
                Blocked: true,
                Category: 'blocked-domain',
                Reason: 'Blocked: target URL or domain is protected by Sensitive-App Guard.',
            };
        }

        if (context.FocusedField && this.IsSensitiveFieldDescriptor(context.FocusedField)) {
            return {
                Blocked: true,
                Category: 'password-field',
                Reason: 'Blocked: focused input is a password, OTP, or sensitive credential field.',
            };
        }

        return { Blocked: false };
    }
}

function extractValidatedHttpHost(rawLower: string): string | null {
    const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:\/|$)/i.test(rawLower);
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(rawLower) && !looksLikeHostPort;

    let host = '';
    if (hasScheme) {
        try {
            const parsed = new URL(rawLower);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return null;
            }
            host = parsed.hostname.toLowerCase();
        } catch {
            return null;
        }
    } else {
        host = rawLower.split('/')[0].split(':')[0].trim();
    }

    if (!host || !/^[a-z0-9.-]+$/.test(host)) {
        return null;
    }
    return host;
}

function normalizeDomainPattern(pattern: string): string {
    let cleanPattern = pattern.trim().toLowerCase();
    if (cleanPattern.startsWith('*://')) {
        cleanPattern = cleanPattern.slice(4);
    } else if (cleanPattern.startsWith('https://')) {
        cleanPattern = cleanPattern.slice(8);
    } else if (cleanPattern.startsWith('http://')) {
        cleanPattern = cleanPattern.slice(7);
    }
    const slashIdx = cleanPattern.indexOf('/');
    if (slashIdx >= 0) {
        cleanPattern = cleanPattern.slice(0, slashIdx);
    }
    return cleanPattern;
}

function hasSensitiveAutocompleteToken(autocomplete: string | undefined): boolean {
    const auto = (autocomplete ?? '').trim().toLowerCase();
    if (!auto) {
        return false;
    }
    const tokens = auto
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean);
    for (const token of tokens) {
        if (
            token.startsWith('cc-') ||
            token === 'one-time-code' ||
            token === 'current-password' ||
            token === 'new-password'
        ) {
            return true;
        }
    }
    return false;
}

function isAuthChallengeUrl(rawUrl: string): boolean {
    const trimmed = (rawUrl ?? '').trim();
    let candidatePath = trimmed.toLowerCase();
    try {
        const parsed = new URL(trimmed);
        const host = parsed.hostname.toLowerCase();
        const pathname = parsed.pathname.toLowerCase();
        if (
            host === 'login.microsoftonline.com' ||
            (host === 'accounts.google.com' && pathname.startsWith('/v3/signin'))
        ) {
            return true;
        }
        candidatePath = pathname;
    } catch {
        // Non-URL string; inspect path segments directly
    }

    const cleanPath = candidatePath.split('?')[0].split('#')[0];
    const segments = cleanPath.split('/').filter((s) => s.length > 0);
    const challengeTokens = new Set([
        'login',
        'signin',
        'sign-in',
        'mfa',
        '2fa',
        'two-factor',
        'webauthn',
        'passkey',
    ]);
    for (const seg of segments) {
        if (challengeTokens.has(seg)) {
            return true;
        }
        if ((seg === 'oauth' || seg === 'oauth2') && segments.includes('authorize')) {
            return true;
        }
    }
    return false;
}
