/**
 * @fileoverview Consent evaluation for MJ Pages (`Page.Configuration.ConsentMode`, DNT/GPC,
 * consent cookie, trusted-proxy geography, and `CookieCaptureAllowlist`).
 * @module @memberjunction/server/pages
 */
import type { IPageConfiguration, PageConsentMode } from '@memberjunction/public-pages-core';

/** First-party cookie carrying the visitor's consent choice (`all` | `analytics` | `functional` | `none`). */
export const PAGES_CONSENT_COOKIE = 'mj_consent';

/**
 * Jurisdictions (ISO-3166-1 alpha-2) where `jurisdiction_auto` requires opt-in: the EU/EEA
 * (GDPR + ePrivacy), the United Kingdom (UK GDPR / PECR), and Switzerland (revFADP).
 */
const OPT_IN_JURISDICTIONS = new Set<string>([
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
    'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH',
]);

/** Inputs to {@link EvaluatePageConsent}. */
export interface PageConsentInput {
    Configuration: IPageConfiguration | null;
    /** Parsed request cookies. */
    Cookies: Record<string, string>;
    /** True when `DNT: 1` or `Sec-GPC: 1` was sent. */
    PrivacySignal: boolean;
    /** Trusted-proxy country code, when known. */
    CountryCode?: string | null;
}

/** What the visitor's consent allows on this request. */
export interface PageConsentDecision {
    /** Effective mode after defaults (`jurisdiction_auto`). */
    Mode: PageConsentMode;
    /**
     * Analytics capture allowed: visitor-linked page views, UTM/click/referrer attribution,
     * session cookie, captured cookies, and the client beacon. When false, page views are still
     * counted but fully anonymized (no visitor, session, attribution, or cookies).
     */
    AnalyticsAllowed: boolean;
    /** Strictly-necessary functional cookies allowed (sticky split-test assignment). */
    FunctionalCookiesAllowed: boolean;
    /** First-party cookie values permitted by `CookieCaptureAllowlist` (empty unless analytics allowed). */
    CapturedCookies: Record<string, string>;
    /** Machine-readable reason (for event `Properties`). */
    Reason: 'granted' | 'privacy_signal' | 'functional_only' | 'opt_in_required' | 'opted_out' | 'default_opt_out';
}

/** Evaluates consent for one page request. Never throws. */
export function EvaluatePageConsent(input: PageConsentInput): PageConsentDecision {
    const mode: PageConsentMode = input.Configuration?.ConsentMode ?? 'jurisdiction_auto';
    const choice = (input.Cookies[PAGES_CONSENT_COOKIE] ?? '').trim().toLowerCase();
    const functional = choice !== 'none';
    const decide = (analytics: boolean, reason: PageConsentDecision['Reason']): PageConsentDecision => ({
        Mode: mode,
        AnalyticsAllowed: analytics,
        FunctionalCookiesAllowed: functional,
        CapturedCookies: analytics ? captureAllowlistedCookies(input.Configuration?.CookieCaptureAllowlist, input.Cookies) : {},
        Reason: reason,
    });
    if (input.PrivacySignal) {
        return decide(false, 'privacy_signal');
    }
    if (mode === 'functional_only') {
        return decide(false, 'functional_only');
    }
    const optedIn = choice === 'all' || choice === 'analytics';
    const requiresOptIn = mode === 'require_opt_in' || (mode === 'jurisdiction_auto' && OPT_IN_JURISDICTIONS.has((input.CountryCode ?? '').toUpperCase()));
    if (requiresOptIn) {
        return optedIn ? decide(true, 'granted') : decide(false, 'opt_in_required');
    }
    if (choice === 'none' || choice === 'functional') {
        return decide(false, 'opted_out');
    }
    return decide(true, optedIn ? 'granted' : 'default_opt_out');
}

/** Copies only allowlisted cookie names (exact, case-sensitive) with bounded values. */
function captureAllowlistedCookies(allowlist: string[] | undefined, cookies: Record<string, string>): Record<string, string> {
    const captured: Record<string, string> = {};
    for (const name of allowlist ?? []) {
        const value = typeof name === 'string' ? cookies[name] : undefined;
        if (value !== undefined && /^[A-Za-z0-9_.-]{1,64}$/.test(name)) {
            captured[name] = value.slice(0, 256);
        }
    }
    return captured;
}
