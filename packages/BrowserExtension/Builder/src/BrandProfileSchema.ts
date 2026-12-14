/**
 * @fileoverview Zod validation schema for `mj-extension-brand.json` White-Label Brand Profiles.
 */

import { z } from 'zod';
import type { ExtensionBrandProfile } from '@memberjunction/browser-extension-core';

const HexColorRegex = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SemverRegex = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const HttpUrlSchema = z
    .string()
    .trim()
    .url()
    .refine(
        (u) => u.startsWith('https://') || u.startsWith('http://'),
        'URL must use https:// or http:// protocol'
    );

/**
 * Zod schema validating an OAuth 2.0 / OIDC PKCE provider entry on {@link ExtensionBrandProfileSchema}.
 */
export const ExtensionOAuthProviderSchema = z.object({
    /** Provider discriminator (`'msal' | 'auth0' | 'okta' | 'cognito' | 'custom-oidc'`). */
    Type: z.enum(['msal', 'auth0', 'okta', 'cognito', 'custom-oidc']),
    /** Human-readable sign-in button label. */
    DisplayName: z.string().trim().min(1).max(64).optional(),
    /** Public OAuth 2.0 / OIDC client ID (whitespace-only strings rejected; trimmed consistently with Core). */
    ClientId: z.string().trim().min(1, 'OAuth ClientId must be a non-empty string'),
    /** OIDC authority URL. */
    Authority: z.string().trim().min(1).optional(),
    /** OAuth tenant domain. */
    Domain: z.string().trim().min(1).optional(),
    /** OIDC issuer URL. */
    Issuer: z.string().trim().min(1).optional(),
    /** Explicit authorization endpoint URL for custom OIDC providers. */
    AuthorizationEndpoint: HttpUrlSchema.optional(),
    /** Explicit token endpoint URL for custom OIDC providers. */
    TokenEndpoint: HttpUrlSchema.optional(),
    /** Requested OAuth scopes. */
    Scopes: z.array(z.string().trim().min(1)).optional(),
    /** Explicit redirect URI when `UseChromeIdentityRedirect` is `false`. */
    RedirectUri: HttpUrlSchema.optional(),
});

/**
 * Zod schema validating a white-label `mj-extension-brand.json` profile, including
 * store listing metadata (`PrivacyPolicyURL`, `SupportURL`, `HomepageURL`, `MinimumChromeVersion`),
 * white-label display names (`PortalDisplayName`, `PlatformDisplayName`, `HeaderLogoUrl`),
 * and OAuth PKCE configuration (`OAuthProviders`, `UseChromeIdentityRedirect`).
 */
export const ExtensionBrandProfileSchema = z.object({
    BrandSlug: z
        .string()
        .min(2)
        .max(40)
        .regex(/^[a-z0-9-]+$/, 'BrandSlug must be lowercase alphanumeric with hyphens'),
    BrandName: z
        .string()
        .min(2)
        .max(45, 'Chrome Web Store requires BrandName to be at most 45 characters'),
    ShortName: z
        .string()
        .min(2)
        .max(12, 'Chrome Web Store requires ShortName to be at most 12 characters'),
    Version: z
        .string()
        .regex(SemverRegex, 'Version must be a valid semantic version (e.g. 6.3.0)'),
    Description: z
        .string()
        .min(10)
        .max(132, 'Chrome Web Store requires Description to be at most 132 characters'),
    AssistantDisplayName: z.string().min(1).max(32),
    AgentTabLabel: z.string().min(1).max(32).optional(),
    SidePanelHeaderTitle: z.string().min(1).max(60).optional(),
    /** White-label display name for the host web portal. */
    PortalDisplayName: z.string().trim().min(1).max(60).optional(),
    /** White-label display name for the backend platform. */
    PlatformDisplayName: z.string().trim().min(1).max(60).optional(),
    /** Optional brand mark image URL, data URI, or relative extension asset path. */
    HeaderLogoUrl: z.string().trim().min(1).optional(),
    Tagline: z.string().min(2).max(96),
    DefaultServerUrl: z.string().optional(),
    DefaultPortalUrl: z.string().optional(),
    DefaultAuthProvider: z.enum(['msal', 'auth0', 'okta', 'cognito', 'custom-oidc']).optional(),
    /** Typed OAuth 2.0 / OIDC PKCE provider entries. */
    OAuthProviders: z.array(ExtensionOAuthProviderSchema).optional(),
    /** Uses `chrome.identity.getRedirectURL()` when true. */
    UseChromeIdentityRedirect: z.boolean().optional(),
    /** Store privacy policy URL. */
    PrivacyPolicyURL: HttpUrlSchema.optional(),
    /** Store support and helpdesk URL. */
    SupportURL: HttpUrlSchema.optional(),
    /** Product homepage URL stamped into `manifest.json` `homepage_url`. */
    HomepageURL: HttpUrlSchema.optional(),
    /** Minimum Chromium browser version stamped into `manifest.json` `minimum_chrome_version`. */
    MinimumChromeVersion: z.string().regex(/^\d+(?:\.\d+)*$/).optional(),
    /** Default run privacy mode (`'Standard' | 'EphemeralPayload'`). */
    RunPrivacyMode: z.enum(['Standard', 'EphemeralPayload']).optional(),
    KeyboardShortcut: z.string().optional(),
    FirefoxExtensionID: z.string().optional(),
    SafariBundleIdentifier: z.string().optional(),
    SupportedBrowsers: z.array(z.enum(['chrome', 'edge', 'firefox', 'safari'])).optional(),
    BrandKitID: z.string().optional(),
    DefaultControlBackend: z.enum(['content-script', 'debugger-cdp', 'auto']),
    IncludeDebuggerPermission: z.boolean(),
    HostPermissions: z.array(z.string().min(1)).min(1),
    ExternallyConnectableMatches: z.array(z.string().min(1)).min(1),
    BlockedDomains: z.array(z.string()),
    ThemeSeeds: z.object({
        primary: z.string().regex(HexColorRegex, 'primary seed must be a valid hex color (#RRGGBB)'),
        accent: z
            .string()
            .regex(HexColorRegex, 'accent seed must be a valid hex color (#RRGGBB)')
            .optional(),
        tertiary: z
            .string()
            .regex(HexColorRegex, 'tertiary seed must be a valid hex color (#RRGGBB)')
            .optional(),
        neutralChroma: z.number().finite().min(0).max(1).optional(),
        vibrancy: z.number().finite().min(0.5).max(2).optional(),
        radius: z.number().finite().min(0).max(24).optional(),
        depth: z.number().finite().min(0).max(3).optional(),
        fontFamily: z.string().optional(),
        fontFamilyMono: z.string().optional(),
    }),
    Icons: z.object({
        Icon16: z.string().min(1),
        Icon32: z.string().min(1),
        Icon48: z.string().min(1),
        Icon128: z.string().min(1),
    }),
    SuggestedPrompts: z.array(z.string()).optional(),
});

/**
 * Alias for {@link ExtensionBrandProfileSchema}.
 */
export const BrandProfileSchema = ExtensionBrandProfileSchema;

/**
 * Validate an unknown JSON payload against {@link ExtensionBrandProfileSchema} and return
 * the strongly-typed {@link ExtensionBrandProfile}.
 */
export function ValidateExtensionBrandProfile(input: unknown): ExtensionBrandProfile {
    return ExtensionBrandProfileSchema.parse(input) as ExtensionBrandProfile;
}
