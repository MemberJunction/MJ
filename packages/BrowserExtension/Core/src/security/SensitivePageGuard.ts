/**
 * @fileoverview Zero-Trust `SensitivePageGuard` for the MemberJunction Browser Extension.
 *
 * Enforces three layers of protection before any DOM probe or screenshot leaves the active tab:
 * 1. **Blocked-Domain Enforcement:** Password vaults (`*.1password.com`, `*.bitwarden.com`), consumer banking
 *    (`*.bank.*`), browser-internal pages (`chrome://*`), and admin-configured `BlockedDomains` wildcards.
 * 2. **Automatic Field Redaction:** `input[type="password"]`, credit-card (`autocomplete="cc-*"`), and OTP
 *    (`autocomplete="one-time-code"`) field values are masked to `'••••••••'` before leaving the content script.
 * 3. **Auth / MFA Challenge Detection:** Detects login, SSO, MFA, or passkey prompts during guided workflows so
 *    `LocalBrowserChannel` automatically pauses autonomous execution (`WaitForUserAction`) until the user completes sign-in.
 *
 * @module @memberjunction/browser-extension-core
 */

import { BoundingBox, InteractiveElement } from '@memberjunction/computer-use/browser-probe';
import type { BrowserInteractiveElement, BrowserPageStateSnapshot } from '../types/extension-types.js';

/** Sentinel string used to mask redacted password, credit-card, and OTP values. */
export const REDACTED_SENTINEL = '••••••••';

/** Default blocked domain patterns enforced when no custom list is supplied. */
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
 * Handles exact schemes (`http`, `https`, wildcard), subdomain wildcards (`https://*.example.com/...`),
 * localhost wildcard ports (`http://localhost:port/...`), and rejects arbitrary origins, `<all_urls>`,
 * wildcard-all hosts, and non-`http(s):` schemes.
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
        if (typeof rawPattern !== 'string') {
            continue;
        }
        const pattern = rawPattern.trim();
        if (!pattern || pattern === '<all_urls>') {
            continue;
        }

        const match = /^(https?|\*):\/\/([^/:]+)(?::(\d+|\*))?(\/.*)$/i.exec(pattern);
        if (!match) {
            continue;
        }

        const patScheme = match[1].toLowerCase();
        const patHost = match[2].toLowerCase();
        const patPort = match[3] ?? '';
        const patPath = match[4];

        if (patScheme !== '*' && patScheme !== urlScheme) {
            continue;
        }

        // Never permit wildcard-all host patterns on externally_connectable
        if (patHost === '*') {
            continue;
        }

        let hostMatched = false;
        if (patHost.startsWith('*.')) {
            const suffix = patHost.slice(2);
            if (!suffix || !suffix.includes('.') || suffix.includes('*')) {
                continue;
            }
            hostMatched = urlHost === suffix || urlHost.endsWith(`.${suffix}`);
        } else if (!patHost.includes('*')) {
            hostMatched = urlHost === patHost;
        }

        if (!hostMatched) {
            continue;
        }

        if (patPort === '*') {
            // Wildcard port matches any port (explicit or default)
        } else if (patPort.length > 0) {
            if (effectiveUrlPort !== patPort) {
                continue;
            }
        } else if (urlPort.length > 0) {
            const defaultPort = urlScheme === 'https' ? '443' : '80';
            if (urlPort !== defaultPort) {
                continue;
            }
        }

        if (patPath === '/*' || MatchWildcardPattern(patPath, urlPathAndQuery)) {
            return true;
        }
    }

    return false;
}

/**
 * Returns `true` only when `rawUrl` parses as an absolute `http://` or `https://` URL.
 * Rejects `javascript:`, `data:`, `file:`, `blob:`, `view-source:`, `chrome:`, and malformed URLs.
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
 * Options for constructing {@link SensitivePageGuard}.
 */
export interface SensitivePageGuardOptions {
    /** Additional wildcard domain or URL patterns to block. */
    ExtraBlockedDomains?: string[];
}

/**
 * Zero-trust guard protecting sensitive domains, credentials, payment fields, and authentication screens.
 */
export class SensitivePageGuard {
    private readonly blockedPatterns: string[];

    public constructor(options: SensitivePageGuardOptions = {}) {
        this.blockedPatterns = Array.from(
            new Set([...DEFAULT_BLOCKED_DOMAINS, ...(options.ExtraBlockedDomains ?? [])])
        );
    }

    /**
     * Extracts the lowercase hostname from a URL or hostname string.
     */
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
     * Wildcard patterns such as `*.1password.com` also match apex domains (`https://1password.com`),
     * and non-`http:`/`https:` schemes (`blob:`, `view-source:`, `file:`, `javascript:`, `data:`, `chrome:`)
     * fail closed (`true`).
     */
    public IsDomainBlocked(url: string): boolean {
        const raw = (url ?? '').trim().toLowerCase();
        if (!raw) {
            return true;
        }

        const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:\/|$)/i.test(raw);
        const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !looksLikeHostPort;

        let host = '';
        if (hasScheme) {
            try {
                const parsed = new URL(raw);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    return true;
                }
                host = parsed.hostname.toLowerCase();
            } catch {
                return true;
            }
        } else {
            host = raw.split('/')[0].split(':')[0].trim();
        }

        if (!host || !/^[a-z0-9.-]+$/.test(host)) {
            return true;
        }

        for (const pattern of this.blockedPatterns) {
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
     * Masks a form field's value to {@link REDACTED_SENTINEL} if it is a password, credit-card (`cc-*`),
     * OTP (`one-time-code`), or secret field.
     */
    public SanitizeFieldValue(field: {
        TagName: string;
        InputType?: string;
        Autocomplete?: string;
        Name?: string;
        Id?: string;
        AriaLabel?: string;
        Value: string;
    }): string {
        if (!field.Value) {
            return field.Value;
        }
        if (this.IsSensitiveFieldDescriptor(field)) {
            return REDACTED_SENTINEL;
        }
        return field.Value;
    }

    /**
     * Checks whether a field descriptor represents a password, credit-card, OTP, or secret input.
     */
    public IsSensitiveFieldDescriptor(field: {
        TagName?: string;
        InputType?: string;
        Autocomplete?: string;
        Name?: string;
        Id?: string;
        AriaLabel?: string;
    }): boolean {
        const inputType = (field.InputType ?? '').trim().toLowerCase();
        if (inputType === 'password') {
            return true;
        }

        const auto = (field.Autocomplete ?? '').trim().toLowerCase();
        if (auto) {
            const tokens = auto
                .split(' ')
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
        }

        const combined = [field.Name ?? '', field.Id ?? '', field.AriaLabel ?? '']
            .join(' ')
            .toLowerCase();

        return /\b(password|passcode|passphrase|one[-_]?time[-_]?code|otp|totp|2fa|mfa[-_]?code|cvv|cvc|card[-_]?number|cc[-_]?num|ssn|social[-_]?security|client[-_]?secret|api[-_]?secret|private[-_]?key|recovery[-_]?code|secret[-_]?key)\b/.test(
            combined
        );
    }

    /**
     * Detects whether a page is currently presenting an authentication, login, SSO, or MFA challenge screen.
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
        const rawUrl = (signals.Url ?? '').trim();
        const title = (signals.Title ?? '').toLowerCase();

        let candidatePath = rawUrl.toLowerCase();
        try {
            const parsed = new URL(rawUrl);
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
            // Non-URL string; inspect path segments directly below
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

        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (challengeTokens.has(seg)) {
                return true;
            }
            if ((seg === 'oauth' || seg === 'oauth2') && segments.includes('authorize')) {
                return true;
            }
        }

        if (
            /\b(sign in|log in|two-factor authentication|multi-factor authentication|verify your identity|enter verification code)\b/.test(
                title
            )
        ) {
            return true;
        }

        return false;
    }

    /**
     * Returns a sanitized copy of a {@link BrowserPageStateSnapshot} with sensitive element values
     * and leaked sensitive `<textarea>` names masked, sensitive values scrubbed from
     * `VisibleTextExcerpt`, and `VisibleTextExcerpt` / `CapturedSignals` cleared on Auth/MFA screens.
     */
    public SanitizePageSnapshot(snapshot: BrowserPageStateSnapshot): BrowserPageStateSnapshot {
        const sensitiveValues: string[] = [];
        let hasPasswordElement = false;
        let hasOtpElement = false;

        const sanitizedElements: BrowserInteractiveElement[] = snapshot.InteractiveElements.map((el) => {
            const clone = new InteractiveElement() as BrowserInteractiveElement;
            clone.Index = el.Index;
            clone.Role = el.Role;
            clone.Name = el.Name;
            clone.Selector = el.Selector;
            clone.Scope = el.Scope;
            clone.Scrollable = el.Scrollable;
            clone.Disabled = el.Disabled;
            if (el.TagName !== undefined) {
                clone.TagName = el.TagName;
            }
            if (el.InputType !== undefined) {
                clone.InputType = el.InputType;
            }
            if (el.Autocomplete !== undefined) {
                clone.Autocomplete = el.Autocomplete;
            }
            if (el.ElementId !== undefined) {
                clone.ElementId = el.ElementId;
            }
            if (el.ElementName !== undefined) {
                clone.ElementName = el.ElementName;
            }
            if (el.BoundingBox) {
                const box = new BoundingBox();
                box.XMin = el.BoundingBox.XMin;
                box.YMin = el.BoundingBox.YMin;
                box.XMax = el.BoundingBox.XMax;
                box.YMax = el.BoundingBox.YMax;
                clone.BoundingBox = box;
            }

            const inputTypeLower = (el.InputType ?? '').trim().toLowerCase();
            const autoTokens = (el.Autocomplete ?? '')
                .trim()
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean);
            if (
                inputTypeLower === 'password' ||
                autoTokens.includes('current-password') ||
                autoTokens.includes('new-password')
            ) {
                hasPasswordElement = true;
            }
            if (autoTokens.includes('one-time-code')) {
                hasOtpElement = true;
            }

            const isSensitive = this.IsSensitiveFieldDescriptor({
                TagName: el.TagName,
                InputType: el.InputType,
                Autocomplete: el.Autocomplete,
                Name: el.ElementName ?? el.Name,
                Id: el.ElementId,
                AriaLabel: [el.Name, el.Scope].filter(Boolean).join(' '),
            });

            if (isSensitive) {
                const rawVal = typeof el.Value === 'string' ? el.Value.trim() : '';
                if (rawVal && rawVal !== REDACTED_SENTINEL) {
                    if (rawVal.length >= 4) {
                        sensitiveValues.push(rawVal);
                    }
                    if (clone.Name && clone.Name.includes(rawVal)) {
                        clone.Name = clone.Name.split(rawVal).join(REDACTED_SENTINEL);
                    }
                }
                const tagLower = (el.TagName ?? '').trim().toLowerCase();
                if (tagLower === 'textarea' && clone.Name) {
                    const nameTrimmed = clone.Name.trim();
                    const matchesExplicitIdentity =
                        (el.ElementName && nameTrimmed.toLowerCase() === el.ElementName.trim().toLowerCase()) ||
                        (el.ElementId && nameTrimmed.toLowerCase() === el.ElementId.trim().toLowerCase());
                    if (
                        !matchesExplicitIdentity &&
                        (!rawVal || rawVal === REDACTED_SENTINEL || nameTrimmed === rawVal)
                    ) {
                        if (nameTrimmed.length >= 4 && nameTrimmed !== REDACTED_SENTINEL) {
                            sensitiveValues.push(nameTrimmed);
                        }
                        clone.Name = REDACTED_SENTINEL;
                    }
                }
                clone.Value = el.Value ? REDACTED_SENTINEL : el.Value;
            } else {
                clone.Value = el.Value;
            }

            return clone;
        });

        const isAuthOrMfa =
            Boolean(snapshot.IsAuthOrMfaScreen) ||
            this.DetectAuthOrMfaScreen({
                Url: snapshot.Url,
                Title: snapshot.Title,
                VisibleText: '',
                HasPasswordInput: hasPasswordElement,
                HasOtpInput: hasOtpElement,
            });

        const sanitizedVisibleText = isAuthOrMfa
            ? ''
            : this.scrubSensitiveValuesFromText(snapshot.VisibleTextExcerpt ?? '', sensitiveValues);

        return {
            ...snapshot,
            IsAuthOrMfaScreen: isAuthOrMfa,
            VisibleTextExcerpt: sanitizedVisibleText,
            CapturedSignals: isAuthOrMfa ? {} : snapshot.CapturedSignals,
            InteractiveElements: sanitizedElements,
        };
    }

    private scrubSensitiveValuesFromText(text: string, sensitiveValues: string[]): string {
        if (!text || sensitiveValues.length === 0) {
            return text;
        }
        const uniqueSorted = Array.from(
            new Set(sensitiveValues.map((v) => v.trim()).filter((v) => v.length >= 4 && v !== REDACTED_SENTINEL))
        ).sort((a, b) => b.length - a.length);
        let result = text;
        for (const secret of uniqueSorted) {
            if (result.includes(secret)) {
                result = result.split(secret).join(REDACTED_SENTINEL);
            }
        }
        return result;
    }
}
