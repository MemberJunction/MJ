/**
 * @fileoverview Zod validation schema for `mj-extension-brand.json` White-Label Brand Profiles.
 */

import { z } from 'zod';
import {
    IsValidChromeManifestVersion,
    IsValidContextProviderAllowlistKey,
    ValidateBrandProfileSchema,
    ValidateExtensionRelativeAssetPath,
    type ExtensionBrandProfile,
} from '@memberjunction/browser-extension-core';
import {
    IsSingleLabelWildcardMatchPattern,
    IsValidExtensionMatchPattern,
} from '@memberjunction/native-brand-builder';

const HexColorRegex = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const HttpUrlSchema = z
    .string()
    .trim()
    .url()
    .refine((u) => {
        try {
            const parsed = new URL(u);
            return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
        } catch {
            return false;
        }
    }, 'URL must use https:// or http:// protocol');

const RedirectUriSchema = z
    .string()
    .trim()
    .url()
    .refine((u) => {
        try {
            const parsed = new URL(u);
            return (
                (parsed.protocol === 'https:' ||
                    parsed.protocol === 'http:' ||
                    parsed.protocol === 'chrome-extension:') &&
                parsed.hostname.length > 0
            );
        } catch {
            return false;
        }
    }, 'RedirectUri must use https://, http://, or chrome-extension:// protocol');

const optionalCoercedHttpUrl = z.preprocess(
    (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v),
    HttpUrlSchema.optional()
);

const optionalCoercedRedirectUri = z.preprocess(
    (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v),
    RedirectUriSchema.optional()
);

function createIconAssetPathSchema(fieldName: string): z.ZodEffects<z.ZodString, string, string> {
    return z.string().transform((val, ctx) => {
        try {
            return ValidateExtensionRelativeAssetPath(val, fieldName);
        } catch (err: unknown) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: err instanceof Error ? err.message : String(err),
            });
            return z.NEVER;
        }
    });
}

function createSourceIconAssetPathSchema(fieldName: string): z.ZodEffects<z.ZodString, string, string> {
    return z.string().transform((val, ctx) => {
        try {
            const normalized = ValidateExtensionRelativeAssetPath(val, fieldName);
            const lower = normalized.toLowerCase();
            if (!lower.endsWith('.svg') && !lower.endsWith('.png')) {
                throw new Error(`${fieldName} must point to an .svg or .png file.`);
            }
            return normalized;
        } catch (err: unknown) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: err instanceof Error ? err.message : String(err),
            });
            return z.NEVER;
        }
    });
}

const ExtensionMatchPatternSchema = z
    .string()
    .trim()
    .refine(
        IsValidExtensionMatchPattern,
        'Must be "<all_urls>" or a valid Chrome MV3 match pattern "(*|http|https)://<host>[:<port>]/<path>" with an explicit leading "/" path'
    );

const ExternallyConnectableMatchPatternSchema = ExtensionMatchPatternSchema.refine(
    (pattern) => !IsSingleLabelWildcardMatchPattern(pattern),
    'Single-label wildcard patterns such as "https://*.com/*" are forbidden in ExternallyConnectableMatches; specify at least a second-level domain (e.g. "https://*.example.com/*" or "https://portal.example.com/*")'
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
    AuthorizationEndpoint: optionalCoercedHttpUrl,
    /** Explicit token endpoint URL for custom OIDC providers. */
    TokenEndpoint: optionalCoercedHttpUrl,
    /** Requested OAuth scopes. */
    Scopes: z.array(z.string().trim().min(1)).optional(),
    /** Explicit redirect URI when `UseChromeIdentityRedirect` is `false` (supports `chrome-extension://`). */
    RedirectUri: optionalCoercedRedirectUri,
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
        .trim()
        .min(2)
        .max(40)
        .regex(/^[a-z0-9-]+$/, 'BrandSlug must be lowercase alphanumeric with hyphens'),
    BrandName: z
        .string()
        .trim()
        .min(2)
        .max(45, 'Chrome Web Store requires BrandName to be at most 45 characters'),
    ShortName: z
        .string()
        .trim()
        .min(2)
        .max(12, 'Chrome Web Store requires ShortName to be at most 12 characters'),
    Version: z
        .string()
        .trim()
        .refine(
            IsValidChromeManifestVersion,
            'Version must be a valid Chrome manifest version (1-4 dot-separated integers between 0 and 65535, not all zero, with no prerelease suffix — e.g. 6.3.0)'
        ),
    Description: z
        .string()
        .trim()
        .min(10)
        .max(132, 'Chrome Web Store requires Description to be at most 132 characters'),
    AssistantDisplayName: z.string().trim().min(1).max(32),
    AgentTabLabel: z.string().trim().min(1).max(32).optional(),
    SidePanelHeaderTitle: z.string().trim().min(1).max(96).optional(),
    /** White-label display name for the host web portal. */
    PortalDisplayName: z.string().trim().min(1).max(60).optional(),
    /** White-label display name for the backend platform. */
    PlatformDisplayName: z.string().trim().min(1).max(60).optional(),
    /** Optional brand mark image URL, data URI, or relative extension asset path. */
    HeaderLogoUrl: z.string().trim().min(1).optional(),
    Tagline: z.string().trim().min(2).max(96),
    DefaultServerUrl: z.string().trim().optional(),
    DefaultPortalUrl: z.string().trim().optional(),
    DefaultAuthProvider: z.enum(['msal', 'auth0', 'okta', 'cognito', 'custom-oidc']).optional(),
    /** Typed OAuth 2.0 / OIDC PKCE provider entries. */
    OAuthProviders: z.array(ExtensionOAuthProviderSchema).optional(),
    /** Uses `chrome.identity.getRedirectURL()` when true. */
    UseChromeIdentityRedirect: z.boolean().optional(),
    /** Store privacy policy URL. */
    PrivacyPolicyURL: optionalCoercedHttpUrl,
    /** Store support and helpdesk URL. */
    SupportURL: optionalCoercedHttpUrl,
    /** Product homepage URL stamped into `manifest.json` `homepage_url`. */
    HomepageURL: optionalCoercedHttpUrl,
    /** Minimum Chromium browser version stamped into `manifest.json` `minimum_chrome_version`. */
    MinimumChromeVersion: z.string().regex(/^\d+(?:\.\d+)*$/).optional(),
    /** Default run privacy mode (`'Standard' | 'EphemeralPayload'`). */
    RunPrivacyMode: z.enum(['Standard', 'EphemeralPayload']).optional(),
    KeyboardShortcut: z.string().trim().optional(),
    FirefoxExtensionID: z.string().trim().optional(),
    SafariBundleIdentifier: z.string().trim().optional(),
    SupportedBrowsers: z.array(z.enum(['chrome', 'edge', 'firefox', 'safari'])).optional(),
    BrandKitID: z.string().trim().optional(),
    DistributionFlavor: z.enum(['public-cws', 'enterprise-mdm']).optional(),
    DefaultControlBackend: z.enum(['content-script', 'debugger-cdp', 'auto']),
    IncludeDebuggerPermission: z.boolean(),
    IncludeOffscreenPermission: z.boolean().optional(),
    HostPermissions: z.array(ExtensionMatchPatternSchema),
    OptionalHostPermissions: z.array(ExtensionMatchPatternSchema).optional(),
    ExternallyConnectableMatches: z.array(ExternallyConnectableMatchPatternSchema),
    BlockedDomains: z.array(z.string()),
    SourceIconSvgPath: createSourceIconAssetPathSchema('BrandProfile.SourceIconSvgPath').optional(),
    /** Runtime allowlist of enabled context provider keys, Open App slugs, or shorthand aliases. */
    EnabledContextProviders: z
        .array(
            z
                .string()
                .trim()
                .min(1)
                .refine(
                    IsValidContextProviderAllowlistKey,
                    'Provider key must be a valid alphanumeric slug or key (e.g. "linkedin-person", "bizapps-sales", "inbox-capture", or alias "linkedin")'
                )
        )
        .optional(),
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
        Icon16: createIconAssetPathSchema('BrandProfile.Icons.Icon16'),
        Icon32: createIconAssetPathSchema('BrandProfile.Icons.Icon32'),
        Icon48: createIconAssetPathSchema('BrandProfile.Icons.Icon48'),
        Icon128: createIconAssetPathSchema('BrandProfile.Icons.Icon128'),
    }),
    SuggestedPrompts: z.array(z.string().trim().min(1)).optional(),
}).superRefine((profile, ctx) => {
    if (profile.DistributionFlavor !== 'public-cws') {
        if (profile.HostPermissions.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.too_small,
                minimum: 1,
                type: 'array',
                inclusive: true,
                path: ['HostPermissions'],
                message: 'HostPermissions must contain at least one pattern',
            });
        }
        if (profile.ExternallyConnectableMatches.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.too_small,
                minimum: 1,
                type: 'array',
                inclusive: true,
                path: ['ExternallyConnectableMatches'],
                message: 'ExternallyConnectableMatches must contain at least one pattern',
            });
        }
    }
});

/**
 * Alias for {@link ExtensionBrandProfileSchema}.
 */
export const BrandProfileSchema = ExtensionBrandProfileSchema;

/**
 * Validate an unknown JSON payload against {@link ExtensionBrandProfileSchema} and Core's
 * {@link ValidateBrandProfileSchema} to guarantee 100% validation parity.
 */
export function ValidateExtensionBrandProfile(input: unknown): ExtensionBrandProfile {
    const parsed = ExtensionBrandProfileSchema.parse(input);
    return ValidateBrandProfileSchema(parsed);
}
