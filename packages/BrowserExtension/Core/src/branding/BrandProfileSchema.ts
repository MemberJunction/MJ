/**
 * @fileoverview Framework-agnostic white-label Brand Profile schema metadata and validator
 * for `@memberjunction/browser-extension-core`.
 *
 * Defines {@link BrandProfileSchema} with strongly-typed field contracts (zero `any`) covering
 * store listing metadata (`PrivacyPolicyURL`, `SupportURL`, `HomepageURL`, `MinimumChromeVersion`),
 * white-label UI strings (`PortalDisplayName`, `PlatformDisplayName`, `HeaderLogoUrl`), and
 * OAuth 2.0 / OIDC PKCE configuration (`OAuthProviders`, `UseChromeIdentityRedirect`).
 *
 * @module @memberjunction/browser-extension-core
 */

import type {
    BrowserTarget,
    ExtensionBrandProfile,
    ExtensionDistributionFlavor,
    ExtensionOAuthProviderConfig,
    ExtensionOAuthProviderKind,
    ExtensionRunPrivacyMode,
} from '../types/extension-types.js';
import { IsValidContextProviderAllowlistKey } from '../braiding/BaseExtensionContextProvider.js';

/**
 * Strongly typed field descriptor inside {@link BrandProfileSchema}.
 */
export interface BrandProfileFieldDescriptor {
    /** Exact property name on {@link ExtensionBrandProfile}. */
    readonly Name: keyof ExtensionBrandProfile;
    /** Logical JSON type of the property. */
    readonly Type: 'string' | 'boolean' | 'object' | 'array';
    /** Whether the field is required in every valid brand profile. */
    readonly Required: boolean;
    /** Human-readable JSDoc description of the property's white-label or store role. */
    readonly Description: string;
}

const VALID_OAUTH_PROVIDER_KINDS: ReadonlySet<ExtensionOAuthProviderKind> = new Set([
    'msal',
    'auth0',
    'okta',
    'cognito',
    'custom-oidc',
]);

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const CHROME_MANIFEST_VERSION_PART_PATTERN = /^(?:0|[1-9]\d{0,4})$/;
const CHROME_MANIFEST_VERSION_MAX_PARTS = 4; // Chrome MV3 manifest.version permits 1-4 dot-separated integers
const CHROME_MANIFEST_VERSION_MAX_PART = 65535; // Chrome MV3 manifest.version requires each integer in 0..65535
const SLUG_PATTERN = /^[a-z0-9-]+$/;
const CHROME_VERSION_PATTERN = /^\d+(?:\.\d+)*$/;
const STRICT_MATCH_PATTERN =
    /^(\*|https?):\/\/(\[[^\]]+\]|[^/:?#\s@]+)(?::(\d+|\*))?(\/[^\s#]*)$/;
const CONTROL_OR_WHITESPACE_PATTERN = /[\u0000-\u001f\u007f\s]/;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const IPV4_DOTTED_NUMERIC_PATTERN = /^\d+(?:\.\d+)*$/;
const IPV4_STRICT_PATTERN = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_BRACKETED_PATTERN = /^\[[0-9a-fA-F:]+]$/;
const PORT_NUMBER_PATTERN = /^[1-9]\d{0,4}$/;
const MAX_DNS_HOSTNAME_LENGTH = 253; // RFC 1035 maximum FQDN hostname length
const MAX_TCP_PORT = 65535; // RFC 793 maximum 16-bit TCP port number
const VALID_BROWSER_TARGETS: ReadonlySet<BrowserTarget> = new Set(['chrome', 'edge', 'firefox', 'safari']);

function isValidMatchPatternDnsHost(host: string): boolean {
    if (!host || host.length > MAX_DNS_HOSTNAME_LENGTH) {
        return false;
    }
    if (IPV4_DOTTED_NUMERIC_PATTERN.test(host)) {
        return IPV4_STRICT_PATTERN.test(host);
    }
    return host.split('.').every((label) => DNS_LABEL_PATTERN.test(label));
}

function isValidMatchPatternHost(host: string): boolean {
    if (!host) {
        return false;
    }
    if (host === '*') {
        return true;
    }
    if (host.startsWith('[')) {
        return IPV6_BRACKETED_PATTERN.test(host) && host.includes(':');
    }
    if (host.startsWith('*.')) {
        const suffix = host.slice(2);
        return !suffix.includes('*') && isValidMatchPatternDnsHost(suffix);
    }
    return !host.includes('*') && isValidMatchPatternDnsHost(host);
}

function isValidMatchPatternPort(port: string | undefined): boolean {
    if (port === undefined || port === '' || port === '*') {
        return true;
    }
    return PORT_NUMBER_PATTERN.test(port) && Number(port) <= MAX_TCP_PORT;
}

/**
 * Validates Chrome MV3 web match pattern syntax (`<all_urls>` or
 * `(*|http|https)://<host>[:<port>]/<path>` with an explicit leading `/` path).
 */
export function IsValidChromeMatchPattern(rawPattern: string): boolean {
    const trimmed = rawPattern.trim();
    if (!trimmed || CONTROL_OR_WHITESPACE_PATTERN.test(trimmed)) {
        return false;
    }
    if (trimmed === '<all_urls>') {
        return true;
    }
    const match = STRICT_MATCH_PATTERN.exec(trimmed);
    if (!match) {
        return false;
    }
    const host = match[2].toLowerCase();
    const pathPart = match[4] ?? '';
    return isValidMatchPatternHost(host) && isValidMatchPatternPort(match[3]) && pathPart.startsWith('/');
}

/**
 * Returns `true` when `rawPattern` uses a single-label wildcard host such as `*.com` or `*.org`,
 * which Chrome forbids in `externally_connectable.matches`.
 */
export function IsSingleLabelWildcardChromeMatchPattern(rawPattern: string): boolean {
    if (!IsValidChromeMatchPattern(rawPattern)) {
        return false;
    }
    const trimmed = rawPattern.trim();
    if (trimmed === '<all_urls>') {
        return false;
    }
    const match = STRICT_MATCH_PATTERN.exec(trimmed);
    const host = match?.[2]?.toLowerCase() ?? '';
    if (!host.startsWith('*.')) {
        return false;
    }
    const rawSuffix = host.slice(2);
    let end = rawSuffix.length;
    while (end > 0 && rawSuffix.charCodeAt(end - 1) === 0x2e /* '.' */) {
        end--;
    }
    const suffix = rawSuffix.slice(0, end);
    return suffix.length > 0 && !suffix.includes('.');
}

/**
 * Validates Chrome / Chromium Manifest V3 `version` format:
 * 1 to 4 dot-separated integers between `0` and `65535`, with no leading zeros on non-zero parts,
 * not all zeros, and no SemVer prerelease or build-metadata suffix.
 */
export function IsValidChromeManifestVersion(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) {
        return false;
    }
    const parts = trimmed.split('.');
    if (parts.length < 1 || parts.length > CHROME_MANIFEST_VERSION_MAX_PARTS) {
        return false;
    }
    let hasNonZero = false;
    for (const part of parts) {
        if (!CHROME_MANIFEST_VERSION_PART_PATTERN.test(part)) {
            return false;
        }
        const value = Number(part);
        if (!Number.isInteger(value) || value < 0 || value > CHROME_MANIFEST_VERSION_MAX_PART) {
            return false;
        }
        if (value > 0) {
            hasNonZero = true;
        }
    }
    return hasNonZero;
}

/**
 * Canonical strongly-typed schema contract for white-label {@link ExtensionBrandProfile} payloads.
 *
 * Includes store listing metadata (`PrivacyPolicyURL`, `SupportURL`, `HomepageURL`,
 * `MinimumChromeVersion`), white-label display branding (`HeaderLogoUrl`, `PortalDisplayName`,
 * `PlatformDisplayName`), and OAuth discovery/PKCE settings (`OAuthProviders`,
 * `UseChromeIdentityRedirect`).
 */
export const BrandProfileSchema = {
    /** Unique lowercase brand slug (`'mj-copilot'`, `'acme-assist'`, `'northwind-portal'`). */
    BrandSlug: {
        Name: 'BrandSlug',
        Type: 'string',
        Required: true,
        Description: 'Unique lowercase alphanumeric brand slug with hyphens.',
    },
    /** Chrome Web Store / Add-ons package display name (max 45 chars). */
    BrandName: {
        Name: 'BrandName',
        Type: 'string',
        Required: true,
        Description: 'Store and package display name (2-45 chars).',
    },
    /** Toolbar / launcher short name (max 12 chars). */
    ShortName: {
        Name: 'ShortName',
        Type: 'string',
        Required: true,
        Description: 'Short extension display name for toolbar badges (2-12 chars).',
    },
    /** Chrome MV3 numeric version string stamped into manifest.json. */
    Version: {
        Name: 'Version',
        Type: 'string',
        Required: true,
        Description: 'Chrome MV3 numeric manifest version (1-4 dot-separated integers 0-65535, not all zero, no prerelease suffix — e.g. 6.3.0).',
    },
    /** Store listing summary description (max 132 chars). */
    Description: {
        Name: 'Description',
        Type: 'string',
        Required: true,
        Description: 'Store package description (10-132 chars).',
    },
    /** Conversational assistant display name shown in the Side Panel header. */
    AssistantDisplayName: {
        Name: 'AssistantDisplayName',
        Type: 'string',
        Required: true,
        Description: 'Assistant persona display name rendered in Side Panel header and greetings.',
    },
    /** Custom label for the Agent conversation tab. */
    AgentTabLabel: {
        Name: 'AgentTabLabel',
        Type: 'string',
        Required: false,
        Description: 'Optional label for the Agent conversation tab.',
    },
    /** Side Panel document title / header title. */
    SidePanelHeaderTitle: {
        Name: 'SidePanelHeaderTitle',
        Type: 'string',
        Required: false,
        Description: 'Optional document title and header title for the Side Panel.',
    },
    /** White-label display name for the host web portal (replaces hardcoded explorer names). */
    PortalDisplayName: {
        Name: 'PortalDisplayName',
        Type: 'string',
        Required: false,
        Description: 'White-label host portal display name shown in sign-in and open-record prompts.',
    },
    /** White-label display name for the underlying platform/workspace. */
    PlatformDisplayName: {
        Name: 'PlatformDisplayName',
        Type: 'string',
        Required: false,
        Description: 'White-label platform display name shown in connection status and entity cards.',
    },
    /** Optional brand mark image URL or extension-relative asset path rendered in `.mj-brand-mark`. */
    HeaderLogoUrl: {
        Name: 'HeaderLogoUrl',
        Type: 'string',
        Required: false,
        Description: 'Optional logo URL, data URI, or relative extension asset path rendered inside .mj-brand-mark.',
    },
    /** Side Panel subtitle / tagline. */
    Tagline: {
        Name: 'Tagline',
        Type: 'string',
        Required: true,
        Description: 'Welcome tagline displayed in the Side Panel header.',
    },
    /** Default server GraphQL URL pre-populated when no MDM lock is active. */
    DefaultServerUrl: {
        Name: 'DefaultServerUrl',
        Type: 'string',
        Required: false,
        Description: 'Default API GraphQL endpoint URL pre-populated in onboarding.',
    },
    /** Default web portal URL opened when launching the portal from the Side Panel. */
    DefaultPortalUrl: {
        Name: 'DefaultPortalUrl',
        Type: 'string',
        Required: false,
        Description: 'Default host portal URL opened from Side Panel launcher buttons.',
    },
    /** Default OAuth/OIDC provider type key. */
    DefaultAuthProvider: {
        Name: 'DefaultAuthProvider',
        Type: 'string',
        Required: false,
        Description: 'Default OAuth provider type key (msal, auth0, okta, cognito, custom-oidc).',
    },
    /** Declarative OAuth/OIDC PKCE provider configurations for white-label sign-in. */
    OAuthProviders: {
        Name: 'OAuthProviders',
        Type: 'array',
        Required: false,
        Description: 'Typed array of OAuth/OIDC PKCE provider definitions for Side Panel authentication.',
    },
    /** Whether OAuth PKCE redirect URIs resolve via `chrome.identity.getRedirectURL()`. */
    UseChromeIdentityRedirect: {
        Name: 'UseChromeIdentityRedirect',
        Type: 'boolean',
        Required: false,
        Description: 'When true, resolves OAuth PKCE redirect URIs via chrome.identity.getRedirectURL().',
    },
    /** Public privacy policy URL for store listings. */
    PrivacyPolicyURL: {
        Name: 'PrivacyPolicyURL',
        Type: 'string',
        Required: false,
        Description: 'Public privacy policy URL required for Chrome Web Store and enterprise submissions.',
    },
    /** Public support/helpdesk URL for store listings and Side Panel help links. */
    SupportURL: {
        Name: 'SupportURL',
        Type: 'string',
        Required: false,
        Description: 'Public support or helpdesk URL for store listings and user support links.',
    },
    /** Public product homepage URL stamped into manifest `homepage_url`. */
    HomepageURL: {
        Name: 'HomepageURL',
        Type: 'string',
        Required: false,
        Description: 'Product homepage URL stamped into manifest.json homepage_url.',
    },
    /** Minimum Chromium browser version stamped into manifest `minimum_chrome_version`. */
    MinimumChromeVersion: {
        Name: 'MinimumChromeVersion',
        Type: 'string',
        Required: false,
        Description: 'Minimum Chromium version string stamped into manifest.json minimum_chrome_version.',
    },
    /** Default privacy mode propagated to chat and handoff runs. */
    RunPrivacyMode: {
        Name: 'RunPrivacyMode',
        Type: 'string',
        Required: false,
        Description: 'Default run privacy mode (Standard or EphemeralPayload).',
    },
    /** Optional Decision D3 distribution flavor (`'public-cws' | 'enterprise-mdm'`). */
    DistributionFlavor: {
        Name: 'DistributionFlavor',
        Type: 'string',
        Required: false,
        Description: 'Decision D3 distribution flavor: public-cws or enterprise-mdm.',
    },
    /** Default control backend mode (`'content-script' | 'debugger-cdp' | 'auto'`). */
    DefaultControlBackend: {
        Name: 'DefaultControlBackend',
        Type: 'string',
        Required: true,
        Description: 'Default browser control backend mode.',
    },
    /** Whether `"debugger"` is added to `optional_permissions` on Chromium builds. */
    IncludeDebuggerPermission: {
        Name: 'IncludeDebuggerPermission',
        Type: 'boolean',
        Required: true,
        Description: 'Controls whether optional debugger permission is declared in Chromium manifest.',
    },
    /** Whether `"offscreen"` permission is included in Chromium manifest. */
    IncludeOffscreenPermission: {
        Name: 'IncludeOffscreenPermission',
        Type: 'boolean',
        Required: false,
        Description: 'Controls whether Chromium offscreen permission is declared (default false in D3 builds).',
    },
    /** Manifest host permission patterns. */
    HostPermissions: {
        Name: 'HostPermissions',
        Type: 'array',
        Required: true,
        Description: 'Web origin patterns granted in host_permissions.',
    },
    /** Optional user-approved host permission patterns placed in `optional_host_permissions`. */
    OptionalHostPermissions: {
        Name: 'OptionalHostPermissions',
        Type: 'array',
        Required: false,
        Description: 'User-approved host permission patterns placed in optional_host_permissions.',
    },
    /** Origins permitted to connect via `externally_connectable`. */
    ExternallyConnectableMatches: {
        Name: 'ExternallyConnectableMatches',
        Type: 'array',
        Required: true,
        Description: 'Origin match patterns allowed to connect via externally_connectable.',
    },
    /** Domain wildcard patterns blocked by `SensitivePageGuard`. */
    BlockedDomains: {
        Name: 'BlockedDomains',
        Type: 'array',
        Required: true,
        Description: 'Blocked domain wildcard patterns enforced by SensitivePageGuard.',
    },
    /** Optional relative path to a single master SVG/PNG icon rasterized via `@resvg/resvg-js`. */
    SourceIconSvgPath: {
        Name: 'SourceIconSvgPath',
        Type: 'string',
        Required: false,
        Description: 'Relative path to a single SVG or PNG icon source rasterized to 16/32/48/128px PNGs.',
    },
    /** Runtime allowlist of enabled context provider keys, Open App slugs, or shorthand aliases. */
    EnabledContextProviders: {
        Name: 'EnabledContextProviders',
        Type: 'array',
        Required: false,
        Description: 'Runtime allowlist of enabled context provider keys, Open App slugs, or shorthand aliases enforced by ExtensionContextProviderRegistry and Connected Apps.',
    },
    /** Theme engine color and typography seeds. */
    ThemeSeeds: {
        Name: 'ThemeSeeds',
        Type: 'object',
        Required: true,
        Description: '@memberjunction/theme-engine palette and typography seeds.',
    },
    /** Relative PNG icon asset paths for 16, 32, 48, and 128px. */
    Icons: {
        Name: 'Icons',
        Type: 'object',
        Required: true,
        Description: 'Relative icon asset paths for 16, 32, 48, and 128px extension icons.',
    },
} as const satisfies Partial<Record<keyof ExtensionBrandProfile, BrandProfileFieldDescriptor>>;

/**
 * Validates that an extension-relative asset path (such as `Icons.Icon16..Icon128` or a relative
 * `HeaderLogoUrl`) contains no path traversal (`..`), leading `/`, backslashes, Windows drive
 * letters, URI schemes, null bytes, or control characters.
 */
export function ValidateExtensionRelativeAssetPath(rawPath: unknown, fieldName: string): string {
    if (typeof rawPath !== 'string') {
        throw new Error(`${fieldName} must be a non-empty extension-relative path.`);
    }
    const trimmed = rawPath.trim();
    if (!trimmed) {
        throw new Error(`${fieldName} must be a non-empty extension-relative path.`);
    }
    if (/[\x00-\x1f\x7f]/.test(trimmed)) {
        throw new Error(`${fieldName} contains disallowed control characters or null bytes.`);
    }
    if (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed)) {
        throw new Error(
            `${fieldName} "${trimmed}" must be a valid extension-relative path without path traversal.`
        );
    }
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
        throw new Error(
            `${fieldName} "${trimmed}" must be a relative path, not a URI scheme.`
        );
    }
    const normalized = trimmed.replace(/^(?:\.\/)+/, '');
    const segments = normalized.split('/');
    if (!normalized || segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
        throw new Error(
            `${fieldName} "${trimmed}" must be a valid extension-relative path without path traversal.`
        );
    }
    return normalized;
}

function isRecord(val: unknown): val is Record<string, unknown> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function assertNonEmptyString(
    record: Record<string, unknown>,
    key: string,
    minLen = 1,
    maxLen?: number
): string {
    const val = record[key];
    if (typeof val !== 'string') {
        throw new Error(`BrandProfile.${key} must be a non-empty string (min length ${minLen}).`);
    }
    const trimmed = val.trim();
    if (trimmed.length < minLen) {
        throw new Error(`BrandProfile.${key} must be a non-empty string (min length ${minLen}).`);
    }
    if (maxLen !== undefined && trimmed.length > maxLen) {
        throw new Error(`BrandProfile.${key} exceeds maximum length ${maxLen}.`);
    }
    return trimmed;
}

function assertOptionalUrlString(
    record: Record<string, unknown>,
    key: string,
    contextPrefix = 'BrandProfile',
    allowChromeExtensionScheme = false
): string | undefined {
    const val = record[key];
    if (val === undefined || val === null) {
        return undefined;
    }
    if (typeof val !== 'string') {
        throw new Error(`${contextPrefix}.${key} must be a string URL when provided.`);
    }
    const trimmed = val.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        const allowedProtocols = allowChromeExtensionScheme
            ? ['https:', 'http:', 'chrome-extension:']
            : ['https:', 'http:'];
        if (!allowedProtocols.includes(parsed.protocol) || !parsed.hostname) {
            throw new Error(`Unsupported protocol "${parsed.protocol}"`);
        }
    } catch {
        const expected = allowChromeExtensionScheme
            ? 'http://, https://, or chrome-extension://'
            : 'http:// or https://';
        throw new Error(`${contextPrefix}.${key} must be a valid ${expected} URL.`);
    }
    return trimmed;
}

function assertOptionalStringField(
    record: Record<string, unknown>,
    key: string,
    contextPrefix = 'BrandProfile',
    maxLen?: number,
    allowEmpty = false,
    trimValue = true
): string | undefined {
    const val = record[key];
    if (val === undefined) {
        return undefined;
    }
    if (typeof val !== 'string' || (!allowEmpty && val.trim().length === 0)) {
        throw new Error(`${contextPrefix}.${key} must be a non-empty string when provided.`);
    }
    const normalized = trimValue ? val.trim() : val;
    if (maxLen !== undefined && normalized.length > maxLen) {
        throw new Error(`${contextPrefix}.${key} exceeds maximum length ${maxLen}.`);
    }
    return normalized;
}

function assertOptionalStringArray(record: Record<string, unknown>, key: string, required = false): string[] | undefined {
    const val = record[key];
    if (val === undefined) {
        if (required) {
            throw new Error(`BrandProfile.${key} is required.`);
        }
        return undefined;
    }
    if (!Array.isArray(val) || val.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
        throw new Error(`BrandProfile.${key} must be an array of non-empty strings.`);
    }
    return val.map((item) => item.trim());
}

function validateOAuthScopes(raw: unknown, contextPrefix: string): string[] | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
        throw new Error(`${contextPrefix}.Scopes must be an array of non-empty strings.`);
    }
    return raw.map((item) => item.trim());
}

function validateOAuthProviders(raw: unknown): ExtensionOAuthProviderConfig[] | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        throw new Error('BrandProfile.OAuthProviders must be an array when specified.');
    }
    return raw.map((entry, idx) => {
        if (!isRecord(entry)) {
            throw new Error(`BrandProfile.OAuthProviders[${idx}] must be an object.`);
        }
        const prefix = `BrandProfile.OAuthProviders[${idx}]`;
        const providerType = entry['Type'];
        if (typeof providerType !== 'string' || !VALID_OAUTH_PROVIDER_KINDS.has(providerType as ExtensionOAuthProviderKind)) {
            throw new Error(`${prefix}.Type is invalid.`);
        }
        const clientId = assertNonEmptyString(entry, 'ClientId', 1).trim();
        const displayName = assertOptionalStringField(entry, 'DisplayName', prefix)?.trim();
        if (displayName !== undefined && displayName.length > 64) {
            throw new Error(`${prefix}.DisplayName exceeds maximum length 64.`);
        }
        const authority = assertOptionalStringField(entry, 'Authority', prefix)?.trim();
        const domain = assertOptionalStringField(entry, 'Domain', prefix)?.trim();
        const issuer = assertOptionalStringField(entry, 'Issuer', prefix)?.trim();
        const authorizationEndpoint = assertOptionalUrlString(entry, 'AuthorizationEndpoint', prefix);
        const tokenEndpoint = assertOptionalUrlString(entry, 'TokenEndpoint', prefix);
        const redirectUri = assertOptionalUrlString(entry, 'RedirectUri', prefix, true);
        const scopes = validateOAuthScopes(entry['Scopes'], prefix);
        return {
            Type: providerType as ExtensionOAuthProviderKind,
            DisplayName: displayName,
            ClientId: clientId,
            Authority: authority,
            Domain: domain,
            Issuer: issuer,
            AuthorizationEndpoint: authorizationEndpoint,
            TokenEndpoint: tokenEndpoint,
            Scopes: scopes,
            RedirectUri: redirectUri,
        };
    });
}

function validateSupportedBrowsers(raw: unknown): BrowserTarget[] | undefined {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || !VALID_BROWSER_TARGETS.has(item as BrowserTarget))) {
        throw new Error('BrandProfile.SupportedBrowsers must be an array of chrome, edge, firefox, or safari.');
    }
    return [...(raw as BrowserTarget[])];
}

function assertOptionalNumberField(
    record: Record<string, unknown>,
    key: string,
    contextPrefix = 'BrandProfile',
    min?: number,
    max?: number
): number | undefined {
    const val = record[key];
    if (val === undefined) {
        return undefined;
    }
    if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new Error(`${contextPrefix}.${key} must be a finite number.`);
    }
    if (min !== undefined && val < min) {
        throw new Error(`${contextPrefix}.${key} must be >= ${min}.`);
    }
    if (max !== undefined && val > max) {
        throw new Error(`${contextPrefix}.${key} must be <= ${max}.`);
    }
    return val;
}

function validateThemeSeeds(rawSeeds: unknown): ExtensionBrandProfile['ThemeSeeds'] {
    if (!isRecord(rawSeeds) || typeof rawSeeds['primary'] !== 'string' || !HEX_COLOR_PATTERN.test(rawSeeds['primary'])) {
        throw new Error('BrandProfile.ThemeSeeds.primary must be a valid hex color (#RRGGBB).');
    }
    const accent = assertOptionalStringField(rawSeeds, 'accent', 'BrandProfile.ThemeSeeds');
    if (accent !== undefined && !HEX_COLOR_PATTERN.test(accent)) {
        throw new Error('BrandProfile.ThemeSeeds.accent must be a valid hex color (#RRGGBB).');
    }
    const tertiary = assertOptionalStringField(rawSeeds, 'tertiary', 'BrandProfile.ThemeSeeds');
    if (tertiary !== undefined && !HEX_COLOR_PATTERN.test(tertiary)) {
        throw new Error('BrandProfile.ThemeSeeds.tertiary must be a valid hex color (#RRGGBB).');
    }
    const neutralChroma = assertOptionalNumberField(rawSeeds, 'neutralChroma', 'BrandProfile.ThemeSeeds', 0, 1);
    const vibrancy = assertOptionalNumberField(rawSeeds, 'vibrancy', 'BrandProfile.ThemeSeeds', 0.5, 2);
    const radius = assertOptionalNumberField(rawSeeds, 'radius', 'BrandProfile.ThemeSeeds', 0, 24);
    const depth = assertOptionalNumberField(rawSeeds, 'depth', 'BrandProfile.ThemeSeeds', 0, 3);
    const fontFamily = assertOptionalStringField(rawSeeds, 'fontFamily', 'BrandProfile.ThemeSeeds', undefined, true);
    const fontFamilyMono = assertOptionalStringField(rawSeeds, 'fontFamilyMono', 'BrandProfile.ThemeSeeds', undefined, true);
    return {
        primary: rawSeeds['primary'],
        accent,
        tertiary,
        neutralChroma,
        vibrancy,
        radius,
        depth,
        fontFamily,
        fontFamilyMono,
    };
}

/**
 * Validates an untyped brand profile JSON payload against {@link BrandProfileSchema}
 * in pure isomorphic TypeScript (zero Node built-ins, zero `any`).
 */
export function ValidateBrandProfileSchema(input: unknown): ExtensionBrandProfile {
    if (!isRecord(input)) {
        throw new Error('BrandProfile must be a JSON object.');
    }

    const brandSlug = assertNonEmptyString(input, 'BrandSlug', 2, 40);
    if (!SLUG_PATTERN.test(brandSlug)) {
        throw new Error('BrandProfile.BrandSlug must be lowercase alphanumeric with hyphens.');
    }

    const brandName = assertNonEmptyString(input, 'BrandName', 2, 45);
    const shortName = assertNonEmptyString(input, 'ShortName', 2, 12);
    const version = assertNonEmptyString(input, 'Version', 1);
    if (!IsValidChromeManifestVersion(version)) {
        throw new Error(
            'BrandProfile.Version must be a valid Chrome manifest version (1-4 dot-separated integers between 0 and 65535, not all zero, with no prerelease suffix — e.g. "6.3.0").'
        );
    }
    const description = assertNonEmptyString(input, 'Description', 10, 132);
    const assistantDisplayName = assertNonEmptyString(input, 'AssistantDisplayName', 1, 32);
    const tagline = assertNonEmptyString(input, 'Tagline', 2, 96);

    const distributionFlavorRaw = input['DistributionFlavor'];
    let distributionFlavor: ExtensionDistributionFlavor | undefined;
    if (distributionFlavorRaw !== undefined) {
        if (distributionFlavorRaw !== 'public-cws' && distributionFlavorRaw !== 'enterprise-mdm') {
            throw new Error('BrandProfile.DistributionFlavor must be public-cws or enterprise-mdm.');
        }
        distributionFlavor = distributionFlavorRaw;
    }

    const includeOffscreenRaw = input['IncludeOffscreenPermission'];
    let includeOffscreenPermission: boolean | undefined;
    if (includeOffscreenRaw !== undefined) {
        if (typeof includeOffscreenRaw !== 'boolean') {
            throw new Error('BrandProfile.IncludeOffscreenPermission must be a boolean.');
        }
        includeOffscreenPermission = includeOffscreenRaw;
    }

    const defaultBackend = input['DefaultControlBackend'];
    if (defaultBackend !== 'content-script' && defaultBackend !== 'debugger-cdp' && defaultBackend !== 'auto') {
        throw new Error('BrandProfile.DefaultControlBackend must be content-script, debugger-cdp, or auto.');
    }
    if (typeof input['IncludeDebuggerPermission'] !== 'boolean') {
        throw new Error('BrandProfile.IncludeDebuggerPermission must be a boolean.');
    }

    const hostPermissions = assertOptionalStringArray(input, 'HostPermissions', true)!;
    if (hostPermissions.length === 0 && distributionFlavor !== 'public-cws') {
        throw new Error('BrandProfile.HostPermissions must contain at least one pattern.');
    }
    for (const pattern of hostPermissions) {
        if (!IsValidChromeMatchPattern(pattern)) {
            throw new Error(
                `BrandProfile.HostPermissions contains invalid Chrome MV3 match pattern "${pattern}": must be "<all_urls>" or "(*|http|https)://<host>[:<port>]/<path>" with an explicit path.`
            );
        }
    }
    const optionalHostPermissions = assertOptionalStringArray(input, 'OptionalHostPermissions', false);
    if (optionalHostPermissions) {
        for (const pattern of optionalHostPermissions) {
            if (!IsValidChromeMatchPattern(pattern)) {
                throw new Error(
                    `BrandProfile.OptionalHostPermissions contains invalid Chrome MV3 match pattern "${pattern}": must be "<all_urls>" or "(*|http|https)://<host>[:<port>]/<path>" with an explicit path.`
                );
            }
        }
    }
    const connectable = assertOptionalStringArray(input, 'ExternallyConnectableMatches', true)!;
    if (connectable.length === 0 && distributionFlavor !== 'public-cws') {
        throw new Error('BrandProfile.ExternallyConnectableMatches must contain at least one pattern.');
    }
    for (const pattern of connectable) {
        if (!IsValidChromeMatchPattern(pattern)) {
            throw new Error(
                `BrandProfile.ExternallyConnectableMatches contains invalid Chrome MV3 match pattern "${pattern}": must be "<all_urls>" or "(*|http|https)://<host>[:<port>]/<path>" with an explicit path.`
            );
        }
        if (IsSingleLabelWildcardChromeMatchPattern(pattern)) {
            throw new Error(
                `BrandProfile.ExternallyConnectableMatches cannot contain single-label wildcard pattern "${pattern}". Specify at least a second-level domain (e.g. "https://*.example.com/*" or "https://portal.example.com/*").`
            );
        }
    }
    const blockedRaw = input['BlockedDomains'];
    if (!Array.isArray(blockedRaw) || blockedRaw.some((b) => typeof b !== 'string')) {
        throw new Error('BrandProfile.BlockedDomains must be a string array.');
    }
    const enabledContextProviders = assertOptionalStringArray(input, 'EnabledContextProviders', false);
    if (enabledContextProviders) {
        for (const key of enabledContextProviders) {
            if (!IsValidContextProviderAllowlistKey(key)) {
                throw new Error(
                    `BrandProfile.EnabledContextProviders contains invalid provider key "${key}": must be a non-empty alphanumeric slug or key.`
                );
            }
        }
    }

    let sourceIconSvgPath: string | undefined;
    if (input['SourceIconSvgPath'] !== undefined) {
        sourceIconSvgPath = ValidateExtensionRelativeAssetPath(
            input['SourceIconSvgPath'],
            'BrandProfile.SourceIconSvgPath'
        );
        const lowerExt = sourceIconSvgPath.toLowerCase();
        if (!lowerExt.endsWith('.svg') && !lowerExt.endsWith('.png')) {
            throw new Error('BrandProfile.SourceIconSvgPath must point to an .svg or .png file.');
        }
    }

    const themeSeeds = validateThemeSeeds(input['ThemeSeeds']);

    const rawIcons = input['Icons'];
    if (!isRecord(rawIcons)) {
        throw new Error('BrandProfile.Icons must define Icon16, Icon32, Icon48, and Icon128 paths.');
    }
    const icon16 = ValidateExtensionRelativeAssetPath(rawIcons['Icon16'], 'BrandProfile.Icons.Icon16');
    const icon32 = ValidateExtensionRelativeAssetPath(rawIcons['Icon32'], 'BrandProfile.Icons.Icon32');
    const icon48 = ValidateExtensionRelativeAssetPath(rawIcons['Icon48'], 'BrandProfile.Icons.Icon48');
    const icon128 = ValidateExtensionRelativeAssetPath(rawIcons['Icon128'], 'BrandProfile.Icons.Icon128');

    const runPrivacyModeRaw = input['RunPrivacyMode'];
    let runPrivacyMode: ExtensionRunPrivacyMode | undefined;
    if (runPrivacyModeRaw !== undefined) {
        if (runPrivacyModeRaw !== 'Standard' && runPrivacyModeRaw !== 'EphemeralPayload') {
            throw new Error('BrandProfile.RunPrivacyMode must be Standard or EphemeralPayload.');
        }
        runPrivacyMode = runPrivacyModeRaw;
    }

    const defaultAuthProviderRaw = input['DefaultAuthProvider'];
    let defaultAuthProvider: ExtensionOAuthProviderKind | undefined;
    if (defaultAuthProviderRaw !== undefined) {
        if (
            typeof defaultAuthProviderRaw !== 'string' ||
            !VALID_OAUTH_PROVIDER_KINDS.has(defaultAuthProviderRaw as ExtensionOAuthProviderKind)
        ) {
            throw new Error(
                'BrandProfile.DefaultAuthProvider must be msal, auth0, okta, cognito, or custom-oidc.'
            );
        }
        defaultAuthProvider = defaultAuthProviderRaw as ExtensionOAuthProviderKind;
    }

    const minChromeRaw = input['MinimumChromeVersion'];
    let minimumChromeVersion: string | undefined;
    if (minChromeRaw !== undefined) {
        if (typeof minChromeRaw !== 'string' || !CHROME_VERSION_PATTERN.test(minChromeRaw)) {
            throw new Error('BrandProfile.MinimumChromeVersion must match numeric dotted version (e.g. 122).');
        }
        minimumChromeVersion = minChromeRaw;
    }

    const useChromeIdentityRaw = input['UseChromeIdentityRedirect'];
    let useChromeIdentityRedirect: boolean | undefined;
    if (useChromeIdentityRaw !== undefined) {
        if (typeof useChromeIdentityRaw !== 'boolean') {
            throw new Error('BrandProfile.UseChromeIdentityRedirect must be a boolean.');
        }
        useChromeIdentityRedirect = useChromeIdentityRaw;
    }

    const privacyPolicyUrl = assertOptionalUrlString(input, 'PrivacyPolicyURL');
    const supportUrl = assertOptionalUrlString(input, 'SupportURL');
    const homepageUrl = assertOptionalUrlString(input, 'HomepageURL');
    const oauthProviders = validateOAuthProviders(input['OAuthProviders']);

    return {
        BrandSlug: brandSlug,
        BrandName: brandName,
        ShortName: shortName,
        Version: version,
        Description: description,
        AssistantDisplayName: assistantDisplayName,
        AgentTabLabel: assertOptionalStringField(input, 'AgentTabLabel', 'BrandProfile', 32, false, true),
        SidePanelHeaderTitle: assertOptionalStringField(input, 'SidePanelHeaderTitle', 'BrandProfile', 96, false, true),
        PortalDisplayName: assertOptionalStringField(input, 'PortalDisplayName', 'BrandProfile', 60, false, true),
        PlatformDisplayName: assertOptionalStringField(input, 'PlatformDisplayName', 'BrandProfile', 60, false, true),
        HeaderLogoUrl: assertOptionalStringField(input, 'HeaderLogoUrl', 'BrandProfile', undefined, false, true),
        Tagline: tagline,
        DefaultServerUrl: assertOptionalStringField(input, 'DefaultServerUrl', 'BrandProfile', undefined, true, true),
        DefaultPortalUrl: assertOptionalStringField(input, 'DefaultPortalUrl', 'BrandProfile', undefined, true, true),
        DefaultAuthProvider: defaultAuthProvider,
        OAuthProviders: oauthProviders,
        UseChromeIdentityRedirect: useChromeIdentityRedirect,
        PrivacyPolicyURL: privacyPolicyUrl,
        SupportURL: supportUrl,
        HomepageURL: homepageUrl,
        MinimumChromeVersion: minimumChromeVersion,
        RunPrivacyMode: runPrivacyMode,
        KeyboardShortcut: assertOptionalStringField(input, 'KeyboardShortcut', 'BrandProfile', undefined, true, true),
        FirefoxExtensionID: assertOptionalStringField(input, 'FirefoxExtensionID', 'BrandProfile', undefined, true, true),
        SafariBundleIdentifier: assertOptionalStringField(input, 'SafariBundleIdentifier', 'BrandProfile', undefined, true, true),
        SupportedBrowsers: validateSupportedBrowsers(input['SupportedBrowsers']),
        BrandKitID: assertOptionalStringField(input, 'BrandKitID', 'BrandProfile', undefined, true, true),
        ...(distributionFlavor !== undefined ? { DistributionFlavor: distributionFlavor } : {}),
        DefaultControlBackend: defaultBackend,
        IncludeDebuggerPermission: input['IncludeDebuggerPermission'],
        ...(includeOffscreenPermission !== undefined
            ? { IncludeOffscreenPermission: includeOffscreenPermission }
            : {}),
        HostPermissions: hostPermissions,
        ...(optionalHostPermissions !== undefined ? { OptionalHostPermissions: optionalHostPermissions } : {}),
        ExternallyConnectableMatches: connectable,
        BlockedDomains: [...(blockedRaw as string[])],
        ...(sourceIconSvgPath !== undefined ? { SourceIconSvgPath: sourceIconSvgPath } : {}),
        ...(enabledContextProviders !== undefined ? { EnabledContextProviders: enabledContextProviders } : {}),
        ThemeSeeds: themeSeeds,
        Icons: {
            Icon16: icon16,
            Icon32: icon32,
            Icon48: icon48,
            Icon128: icon128,
        },
        SuggestedPrompts: assertOptionalStringArray(input, 'SuggestedPrompts'),
    };
}
