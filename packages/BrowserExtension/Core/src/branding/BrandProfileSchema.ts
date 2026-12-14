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
    ExtensionBrandProfile,
    ExtensionOAuthProviderConfig,
    ExtensionOAuthProviderKind,
} from '../types/extension-types.js';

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
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SLUG_PATTERN = /^[a-z0-9-]+$/;

/**
 * Canonical strongly-typed schema contract for white-label {@link ExtensionBrandProfile} payloads.
 *
 * Includes store listing metadata (`PrivacyPolicyURL`, `SupportURL`, `HomepageURL`,
 * `MinimumChromeVersion`), white-label display branding (`HeaderLogoUrl`, `PortalDisplayName`,
 * `PlatformDisplayName`), and OAuth discovery/PKCE settings (`OAuthProviders`,
 * `UseChromeIdentityRedirect`).
 */
export const BrandProfileSchema = {
    /** Unique lowercase brand slug (`'mj-copilot'`, `'betty'`, `'sidecar'`). */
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
    /** Semantic version string stamped into manifest.json. */
    Version: {
        Name: 'Version',
        Type: 'string',
        Required: true,
        Description: 'Semantic version string (e.g. 6.3.0).',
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
    /** Manifest host permission patterns. */
    HostPermissions: {
        Name: 'HostPermissions',
        Type: 'array',
        Required: true,
        Description: 'Web origin patterns granted in host_permissions.',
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
    if (typeof val !== 'string' || val.trim().length < minLen) {
        throw new Error(`BrandProfile.${key} must be a non-empty string (min length ${minLen}).`);
    }
    if (maxLen !== undefined && val.length > maxLen) {
        throw new Error(`BrandProfile.${key} exceeds maximum length ${maxLen}.`);
    }
    return val;
}

function assertOptionalUrlString(record: Record<string, unknown>, key: string): string | undefined {
    const val = record[key];
    if (val === undefined || val === null || val === '') {
        return undefined;
    }
    if (typeof val !== 'string') {
        throw new Error(`BrandProfile.${key} must be a string URL when provided.`);
    }
    try {
        const parsed = new URL(val);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            throw new Error(`Unsupported protocol "${parsed.protocol}"`);
        }
    } catch {
        throw new Error(`BrandProfile.${key} must be a valid http:// or https:// URL.`);
    }
    return val;
}

function assertOptionalStringArray(record: Record<string, unknown>, key: string, required = false): string[] | undefined {
    const val = record[key];
    if (val === undefined) {
        if (required) {
            throw new Error(`BrandProfile.${key} is required.`);
        }
        return undefined;
    }
    if (!Array.isArray(val) || val.some((item) => typeof item !== 'string' || item.length === 0)) {
        throw new Error(`BrandProfile.${key} must be an array of non-empty strings.`);
    }
    return [...val];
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
        const providerType = entry['Type'];
        if (typeof providerType !== 'string' || !VALID_OAUTH_PROVIDER_KINDS.has(providerType as ExtensionOAuthProviderKind)) {
            throw new Error(`BrandProfile.OAuthProviders[${idx}].Type is invalid.`);
        }
        const clientId = assertNonEmptyString(entry, 'ClientId', 1);
        const scopes = assertOptionalStringArray(entry, 'Scopes');
        return {
            Type: providerType as ExtensionOAuthProviderKind,
            DisplayName: typeof entry['DisplayName'] === 'string' ? entry['DisplayName'] : undefined,
            ClientId: clientId,
            Authority: typeof entry['Authority'] === 'string' ? entry['Authority'] : undefined,
            Domain: typeof entry['Domain'] === 'string' ? entry['Domain'] : undefined,
            Issuer: typeof entry['Issuer'] === 'string' ? entry['Issuer'] : undefined,
            AuthorizationEndpoint:
                typeof entry['AuthorizationEndpoint'] === 'string' ? entry['AuthorizationEndpoint'] : undefined,
            TokenEndpoint: typeof entry['TokenEndpoint'] === 'string' ? entry['TokenEndpoint'] : undefined,
            Scopes: scopes,
            RedirectUri: typeof entry['RedirectUri'] === 'string' ? entry['RedirectUri'] : undefined,
        };
    });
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
    if (!SEMVER_PATTERN.test(version)) {
        throw new Error('BrandProfile.Version must be a valid semantic version.');
    }
    const description = assertNonEmptyString(input, 'Description', 10, 132);
    const assistantDisplayName = assertNonEmptyString(input, 'AssistantDisplayName', 1, 32);
    const tagline = assertNonEmptyString(input, 'Tagline', 2, 96);

    const defaultBackend = input['DefaultControlBackend'];
    if (defaultBackend !== 'content-script' && defaultBackend !== 'debugger-cdp' && defaultBackend !== 'auto') {
        throw new Error('BrandProfile.DefaultControlBackend must be content-script, debugger-cdp, or auto.');
    }
    if (typeof input['IncludeDebuggerPermission'] !== 'boolean') {
        throw new Error('BrandProfile.IncludeDebuggerPermission must be a boolean.');
    }

    const hostPermissions = assertOptionalStringArray(input, 'HostPermissions', true)!;
    if (hostPermissions.length === 0) {
        throw new Error('BrandProfile.HostPermissions must contain at least one pattern.');
    }
    const connectable = assertOptionalStringArray(input, 'ExternallyConnectableMatches', true)!;
    if (connectable.length === 0) {
        throw new Error('BrandProfile.ExternallyConnectableMatches must contain at least one pattern.');
    }
    const blockedRaw = input['BlockedDomains'];
    if (!Array.isArray(blockedRaw) || blockedRaw.some((b) => typeof b !== 'string')) {
        throw new Error('BrandProfile.BlockedDomains must be a string array.');
    }

    const rawSeeds = input['ThemeSeeds'];
    if (!isRecord(rawSeeds) || typeof rawSeeds['primary'] !== 'string' || !HEX_COLOR_PATTERN.test(rawSeeds['primary'])) {
        throw new Error('BrandProfile.ThemeSeeds.primary must be a valid hex color (#RRGGBB).');
    }

    const rawIcons = input['Icons'];
    if (
        !isRecord(rawIcons) ||
        typeof rawIcons['Icon16'] !== 'string' ||
        typeof rawIcons['Icon32'] !== 'string' ||
        typeof rawIcons['Icon48'] !== 'string' ||
        typeof rawIcons['Icon128'] !== 'string'
    ) {
        throw new Error('BrandProfile.Icons must define Icon16, Icon32, Icon48, and Icon128 paths.');
    }

    const privacyPolicyUrl = assertOptionalUrlString(input, 'PrivacyPolicyURL');
    const supportUrl = assertOptionalUrlString(input, 'SupportURL');
    const homepageUrl = assertOptionalUrlString(input, 'HomepageURL');
    const oauthProviders = validateOAuthProviders(input['OAuthProviders']);

    return {
        ...(input as Partial<ExtensionBrandProfile>),
        BrandSlug: brandSlug,
        BrandName: brandName,
        ShortName: shortName,
        Version: version,
        Description: description,
        AssistantDisplayName: assistantDisplayName,
        Tagline: tagline,
        DefaultControlBackend: defaultBackend,
        IncludeDebuggerPermission: input['IncludeDebuggerPermission'],
        HostPermissions: hostPermissions,
        ExternallyConnectableMatches: connectable,
        BlockedDomains: [...(blockedRaw as string[])],
        PrivacyPolicyURL: privacyPolicyUrl,
        SupportURL: supportUrl,
        HomepageURL: homepageUrl,
        OAuthProviders: oauthProviders,
        UseChromeIdentityRedirect:
            typeof input['UseChromeIdentityRedirect'] === 'boolean'
                ? input['UseChromeIdentityRedirect']
                : undefined,
        HeaderLogoUrl: typeof input['HeaderLogoUrl'] === 'string' ? input['HeaderLogoUrl'] : undefined,
        PortalDisplayName: typeof input['PortalDisplayName'] === 'string' ? input['PortalDisplayName'] : undefined,
        PlatformDisplayName:
            typeof input['PlatformDisplayName'] === 'string' ? input['PlatformDisplayName'] : undefined,
        MinimumChromeVersion:
            typeof input['MinimumChromeVersion'] === 'string' ? input['MinimumChromeVersion'] : undefined,
        ThemeSeeds: rawSeeds as ExtensionBrandProfile['ThemeSeeds'],
        Icons: rawIcons as ExtensionBrandProfile['Icons'],
    };
}
