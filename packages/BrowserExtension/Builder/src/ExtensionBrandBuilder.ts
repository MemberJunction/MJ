/**
 * @fileoverview `ExtensionBrandBuilder` — White-Label Brand Stamping Factory for
 * MemberJunction Browser Extensions (`MJ Co-Pilot` and custom tenant brands).
 *
 * Responsibilities:
 * 1. Validates `mj-extension-brand.json` via {@link ValidateExtensionBrandProfile}.
 * 2. Derives `--mj-*` CSS design tokens using `@memberjunction/theme-engine` via {@link RuntimeBrandKitHydrator}.
 * 3. Stamps `manifest.json` (including conditional `"debugger"` in `optional_permissions` vs omitted when
 *    `IncludeDebuggerPermission === false`).
 * 4. Copies the compiled standalone Angular 21 Side Panel application (`sidepanel-app/` mounting
 *    `@memberjunction/ng-conversations` + `@memberjunction/ng-browser-extension` directly with zero `<iframe>`
 *    and zero `MJExplorer` shell) and emits Manifest V3 runtime scripts (`content-script.js`,
 *    `service-worker.js`, `brand-config.js`, `offscreen-audio.js`, `sidepanel.html`, `offscreen.html`)
 *    and icons into `UnpackedDir`.
 * 5. Packages a Chrome Web Store ready `.zip` archive (`ZipPath`).
 */

import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import {
    BrowserControlBackendMode,
    BrowserTarget,
    DEFAULT_BLOCKED_DOMAINS,
    EnsureFontFallbackStack,
    ExtensionBrandProfile,
    ExtensionDistributionFlavor,
    ExtensionOAuthProviderConfig,
    ExtensionOAuthProviderKind,
    ExtensionRunPrivacyMode,
    HydratedExtensionBrandTheme,
    REDACTED_SENTINEL,
    RuntimeBrandKitHydrator,
    ValidateExtensionRelativeAssetPath,
} from '@memberjunction/browser-extension-core';
import {
    AssertNoBroadExternallyConnectableMatches,
    FilterLoopbackMatchPatterns,
    RasterizeBrandSourceToPng,
    ResolvePublicCwsHostPermissions,
} from '@memberjunction/native-brand-builder';
import { ValidateExtensionBrandProfile } from './BrandProfileSchema.js';
import { RasterizeBrandIconPng } from './PngIconRasterizer.js';

/** Options controlling manifest stamping behavior in {@link ExtensionBrandBuilder.BuildManifestForBrowser}. */
export interface BuildManifestForBrowserOptions {
    /**
     * When `true`, enforces Decision D3 public store hygiene (strips localhost/127.0.0.1,
     * omits `offscreen` & `debugger`, moves broad host patterns to `optional_host_permissions`,
     * and requires `PrivacyPolicyURL` and `SupportURL`).
     */
    ProductionStoreMode?: boolean;
}

/**
 * Stamped Manifest V3 JSON structure written to `manifest.json` across `chrome`, `edge`, `firefox`, and `safari`.
 */
export interface StampedExtensionManifest {
    manifest_version: 3;
    name: string;
    short_name: string;
    version: string;
    description: string;
    permissions: string[];
    optional_permissions?: string[];
    host_permissions: string[];
    optional_host_permissions?: string[];
    background: {
        service_worker?: string;
        scripts?: string[];
        type: 'module';
    };
    side_panel?: {
        default_path: string;
    };
    sidebar_action?: {
        default_panel: string;
        default_title: string;
        default_icon: Record<string, string>;
    };
    action: {
        default_title: string;
        default_popup?: string;
        default_icon?: Record<string, string>;
    };
    browser_specific_settings?: {
        gecko?: {
            id: string;
            strict_min_version: string;
        };
    };
    content_scripts: Array<{
        matches: string[];
        js: string[];
        run_at: 'document_idle' | 'document_end' | 'document_start';
        all_frames?: boolean;
    }>;
    externally_connectable?: {
        matches: string[];
    };
    storage?: {
        managed_schema: string;
    };
    homepage_url?: string;
    minimum_chrome_version?: string;
    icons: Record<string, string>;
}

/**
 * Chromium enterprise MDM policy schema emitted to `managed-schema.json`
 * (`manifest.storage.managed_schema`).
 */
export interface ChromiumManagedPolicySchema {
    type: 'object';
    properties: {
        LockedServerUrl: { type: 'string'; title: string; description: string };
        AllowedServerUrls: {
            type: 'array';
            title: string;
            description: string;
            items: { type: 'string' };
        };
        LockedSupportPermissionCeiling: {
            type: 'string';
            title: string;
            description: string;
            enum: string[];
        };
        LockedExposureCeiling: {
            type: 'string';
            title: string;
            description: string;
            enum: string[];
        };
        TenantOrganizationID: { type: 'string'; title: string; description: string };
    };
}

/**
 * Companion metadata emitted alongside `manifest.json` for Safari 17+ Web Extensions (`safari-extension-metadata.json`).
 */
export interface SafariExtensionMetadata {
    BundleIdentifier: string;
    ExtensionName: string;
    ShortName: string;
    Version: string;
    XcodeConverterCommand: string;
}

/**
 * Options for building a white-label branded browser extension.
 */
export interface BuildBrandedExtensionOptions {
    /** Path to `mj-extension-brand.json` OR an in-memory `ExtensionBrandProfile` object. */
    BrandSource: string | ExtensionBrandProfile;
    /** Optional base directory for resolving relative brand assets when passing an in-memory profile. */
    BrandSourceDir?: string;
    /** Output root directory where `<BrandSlug>/` unpacked folder and `.zip` archive will be written. */
    OutputRootDir: string;
    /** Target browser engine (`'chrome'` default, `'edge'`, `'firefox'`, or `'safari'`). */
    TargetBrowser?: BrowserTarget;
    /** When `true`, nests the output inside `<OutputRootDir>/<BrandSlug>/<TargetBrowser>`. */
    IncludeBrowserSubdir?: boolean;
    /** Whether to also produce a `.zip` archive (defaults to `true`). */
    CreateZipArchive?: boolean;
    /** Enforces Decision D3 public store submission rules (no localhost, no offscreen, no debugger, requires legal URLs). */
    ProductionStoreMode?: boolean;
}

/**
 * Result returned by {@link ExtensionBrandBuilder.BuildBrandedExtension}.
 */
export interface BuildBrandedExtensionResult {
    /** Target browser that this bundle was compiled for (`'chrome' | 'edge' | 'firefox' | 'safari'`). */
    TargetBrowser: BrowserTarget;
    /** Validated brand profile. */
    BrandProfile: ExtensionBrandProfile;
    /** Stamped `manifest.json` object. */
    Manifest: StampedExtensionManifest;
    /** Hydrated `@memberjunction/theme-engine` CSS theme. */
    Theme: HydratedExtensionBrandTheme;
    /** Absolute path to the unpacked MV3 extension directory (ready for `--load-extension`). */
    UnpackedDir: string;
    /** Absolute path to `manifest.json`. */
    ManifestPath: string;
    /** Absolute path to `brand-theme.css`. */
    StylesheetPath: string;
    /** Absolute path to `safari-extension-metadata.json` when `TargetBrowser === 'safari'`, otherwise `null`. */
    SafariMetadataPath: string | null;
    /** Absolute path to `managed-schema.json` emitted for enterprise Chromium MDM policies. */
    ManagedSchemaPath: string;
    /** Absolute path to the generated `.zip` archive (if `CreateZipArchive !== false`). */
    ZipPath: string | null;
}

/**
 * Options for building a brand profile across multiple browsers (`chrome`, `edge`, `firefox`, `safari`).
 */
export interface BuildMultiBrowserExtensionOptions {
    /** Path to `mj-extension-brand.json` OR an in-memory `ExtensionBrandProfile` object. */
    BrandSource: string | ExtensionBrandProfile;
    /** Optional base directory for resolving relative brand assets when passing an in-memory profile. */
    BrandSourceDir?: string;
    /** Output root directory where `<BrandSlug>/<browser>/` unpacked folders and `.zip` archives will be written. */
    OutputRootDir: string;
    /** Target browsers to compile (defaults to `profile.SupportedBrowsers ?? ['chrome', 'edge', 'firefox', 'safari']`). */
    TargetBrowsers?: BrowserTarget[];
    /** Whether to also produce `.zip` archives (defaults to `true`). */
    CreateZipArchive?: boolean;
    /** Enforces Decision D3 public store submission rules. */
    ProductionStoreMode?: boolean;
}

/**
 * Options for loading an {@link ExtensionBrandProfile} from `mj-sync` metadata rows
 * (`<MetadataDir>/app-agent-settings/` + `<MetadataDir>/brand-kits/`).
 */
export interface LoadBrandProfileFromMetadataOptions {
    /** Root `metadata/` directory containing `app-agent-settings/` and `brand-kits/`. */
    MetadataDir: string;
    /** Optional `MJ: Applications` Name (e.g. `'Data Explorer'`, `'Acme Assist'`, `'Northwind Portal'`) to select. */
    ApplicationName?: string;
    /** Optional `BrandSlug` filter (e.g. `'mj-copilot'`, `'acme-assist'`, `'northwind-portal'`). */
    BrandSlug?: string;
}

/**
 * Options for building one or more browser extension packages directly from `mj-sync` metadata rows.
 */
export interface BuildFromMetadataOptions extends LoadBrandProfileFromMetadataOptions {
    /**
     * Optional base directory for resolving relative brand assets (such as `HeaderLogoUrl`).
     * Defaults to {@link MetadataDir}.
     */
    BrandSourceDir?: string;
    /** Output root directory where unpacked folders and `.zip` archives will be written. */
    OutputRootDir: string;
    /** Single target browser (`'chrome'` default) when building a single target. */
    TargetBrowser?: BrowserTarget;
    /** Multiple target browsers (`['chrome', 'edge', 'firefox', 'safari']`) when building multi-browser packages. */
    TargetBrowsers?: BrowserTarget[];
    /** Whether to also produce `.zip` archives (defaults to `true`). */
    CreateZipArchive?: boolean;
    /** Enforces Decision D3 public store submission rules. */
    ProductionStoreMode?: boolean;
}

/**
 * Result returned by {@link ExtensionBrandBuilder.BuildFromMetadata}.
 */
export interface BuildFromMetadataResult {
    /** Hydrated `ExtensionBrandProfile` merged from `MJ: Applications.AgentSettings.BrowserExtension` + `MJ: Brand Kits`. */
    BrandProfile: ExtensionBrandProfile;
    /** Primary build result (first target browser). */
    PrimaryResult: BuildBrandedExtensionResult;
    /** Map of build results keyed by `BrowserTarget`. */
    BrowserResults: Partial<Record<BrowserTarget, BuildBrandedExtensionResult>>;
}

interface RawBrandKitMetadataRecord {
    fields?: {
        Name?: string;
        Description?: string;
        Style?: {
            Palette?: Array<{ Name?: string; Value?: string }>;
            Typography?: Array<{ Role?: string; FontFamily?: string }>;
        };
    };
    primaryKey?: {
        ID?: string;
    };
}

interface RawApplicationMetadataRecord {
    fields?: {
        Name?: string;
        AgentSettings?: {
            BrowserExtension?: {
                BrandSlug?: string | null;
                ExtensionName?: string | null;
                ShortName?: string | null;
                Description?: string | null;
                Version?: string | null;
                AssistantDisplayName?: string | null;
                AgentTabLabel?: string | null;
                SidePanelHeaderTitle?: string | null;
                Tagline?: string | null;
                PortalDisplayName?: string | null;
                PlatformDisplayName?: string | null;
                HeaderLogoUrl?: string | null;
                DefaultServerUrl?: string | null;
                DefaultPortalUrl?: string | null;
                DefaultAuthProvider?: ExtensionOAuthProviderKind | null;
                OAuthProviders?: ExtensionOAuthProviderConfig[] | null;
                UseChromeIdentityRedirect?: boolean | null;
                PrivacyPolicyURL?: string | null;
                SupportURL?: string | null;
                HomepageURL?: string | null;
                MinimumChromeVersion?: string | null;
                RunPrivacyMode?: ExtensionRunPrivacyMode | null;
                KeyboardShortcut?: string | null;
                FirefoxExtensionID?: string | null;
                SafariBundleIdentifier?: string | null;
                SupportedBrowsers?: BrowserTarget[] | null;
                DistributionFlavor?: ExtensionDistributionFlavor | null;
                DefaultControlBackend?: BrowserControlBackendMode | null;
                AllowDebuggerCDP?: boolean | null;
                IncludeOffscreenPermission?: boolean | null;
                BrandKitID?: string | null;
                BlockedDomains?: string[] | null;
                HostPermissions?: string[] | null;
                OptionalHostPermissions?: string[] | null;
                ExternallyConnectableMatches?: string[] | null;
                SourceIconSvgPath?: string | null;
                EnabledContextProviders?: string[] | null;
            } | null;
        } | null;
    };
    primaryKey?: {
        ID?: string;
    };
}

interface CachedZipEntry {
    compressed: Buffer;
    crc: number;
    rawLength: number;
}

/**
 * Memoizes compressed Deflate + CRC32 buffers for invariant `sidepanel-app/*` assets across multi-browser builds.
 */
const sidePanelZipDeflateCache = new Map<string, CachedZipEntry>();

/**
 * White-Label Brand Stamping Factory for MemberJunction Browser Extensions.
 */
export class ExtensionBrandBuilder {
    private readonly hydrator = new RuntimeBrandKitHydrator();

    /**
     * Load and validate an `mj-extension-brand.json` file from disk.
     */
    public LoadBrandProfileFromFile(brandJsonPath: string): ExtensionBrandProfile {
        const resolved = path.resolve(brandJsonPath);
        const raw = fs.readFileSync(resolved, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        return ValidateExtensionBrandProfile(parsed);
    }

    /**
     * Load and construct a validated {@link ExtensionBrandProfile} directly from `mj-sync` metadata rows
     * in `<MetadataDir>/app-agent-settings/` and `<MetadataDir>/brand-kits/`.
     *
     * Resolves `"BrandKitID": "@lookup:MJ: Brand Kits.Name=<Name>"` (or UUID) against the `MJ: Brand Kits`
     * records, extracts `Style.Palette` (`Primary`, `Navy`/`Secondary`, `Accent`, `Cyan`) and
     * `Style.Typography` (`Headline`, `Body`, `Data`), and merges them with `AgentSettings.BrowserExtension`.
     */
    public LoadBrandProfileFromMetadata(options: LoadBrandProfileFromMetadataOptions): ExtensionBrandProfile {
        const metadataRoot = path.resolve(options.MetadataDir);
        const appSettingsDir = path.join(metadataRoot, 'app-agent-settings');
        const brandKitsDir = path.join(metadataRoot, 'brand-kits');

        const appRows = this.readMetadataRecordsFromDir<RawApplicationMetadataRecord>(appSettingsDir);
        const brandKitRows = this.readMetadataRecordsFromDir<RawBrandKitMetadataRecord>(brandKitsDir);

        const matchedAppRow = appRows.find((row) => {
            const ext = row.fields?.AgentSettings?.BrowserExtension;
            if (!ext) {
                return false;
            }
            if (options.BrandSlug && ext.BrandSlug === options.BrandSlug) {
                return true;
            }
            if (options.ApplicationName) {
                const pk = row.primaryKey?.ID ?? '';
                const nameField = row.fields?.Name ?? '';
                return (
                    nameField === options.ApplicationName ||
                    pk === `@lookup:MJ: Applications.Name=${options.ApplicationName}`
                );
            }
            return true;
        });

        if (!matchedAppRow || !matchedAppRow.fields?.AgentSettings?.BrowserExtension) {
            throw new Error(
                `No MJ: Applications row with AgentSettings.BrowserExtension found in "${appSettingsDir}"` +
                    (options.ApplicationName ? ` for ApplicationName="${options.ApplicationName}"` : '') +
                    (options.BrandSlug ? ` for BrandSlug="${options.BrandSlug}"` : '')
            );
        }

        const ext = matchedAppRow.fields.AgentSettings.BrowserExtension;
        const brandKitRef = ext.BrandKitID ?? '';
        const lookupPrefix = '@lookup:MJ: Brand Kits.Name=';
        const targetBrandKitName = brandKitRef.startsWith(lookupPrefix)
            ? brandKitRef.slice(lookupPrefix.length).trim()
            : brandKitRef.trim();

        const matchedBrandKit =
            brandKitRows.find((bk) => {
                const name = bk.fields?.Name ?? '';
                const id = bk.primaryKey?.ID ?? '';
                return (
                    (targetBrandKitName &&
                        (name.toLowerCase() === targetBrandKitName.toLowerCase() ||
                            id.toLowerCase() === targetBrandKitName.toLowerCase())) ||
                    false
                );
            }) ?? brandKitRows[0];

        const palette = matchedBrandKit?.fields?.Style?.Palette ?? [];
        const typography = matchedBrandKit?.fields?.Style?.Typography ?? [];

        const findColor = (names: string[], fallback: string): string => {
            for (const candidate of names) {
                const found = palette.find(
                    (p) => (p.Name ?? '').toLowerCase() === candidate.toLowerCase() && p.Value
                );
                if (found?.Value) {
                    return found.Value;
                }
            }
            return fallback;
        };

        const findFont = (roles: string[], fallback: string): string => {
            for (const role of roles) {
                const found = typography.find(
                    (t) => (t.Role ?? '').toLowerCase() === role.toLowerCase() && t.FontFamily
                );
                if (found?.FontFamily) {
                    return found.FontFamily;
                }
            }
            return fallback;
        };

        const primaryHex = findColor(['Primary', 'Brand'], '#0076B6');
        const accentHex = findColor(['Accent', 'Cyan', 'Secondary'], '#5CC0ED');
        const tertiaryHex = findColor(['Navy', 'Tertiary', 'Cyan'], '#092340');
        const bodyFont = EnsureFontFallbackStack(
            findFont(['Body', 'Headline'], 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'),
            'sans'
        );
        const monoFont = EnsureFontFallbackStack(
            findFont(['Data', 'Mono'], '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace'),
            'mono'
        );

        const slug = (ext.BrandSlug ?? 'mj-copilot').trim() || 'mj-copilot';
        const extensionName = (
            ext.ExtensionName ??
            matchedBrandKit?.fields?.Name ??
            'MemberJunction Agent'
        ).trim();
        const rawShortCandidate = (ext.ShortName ?? extensionName).trim();
        const shortNameBase =
            rawShortCandidate.length >= 2
                ? rawShortCandidate
                : extensionName.length >= 2
                  ? extensionName
                  : slug;
        const shortName = shortNameBase.slice(0, 12).trim();
        const platformDisplayName = (
            ext.PlatformDisplayName ??
            matchedBrandKit?.fields?.Name ??
            extensionName
        )
            .trim()
            .slice(0, 60);
        const portalDisplayName = (ext.PortalDisplayName ?? `${platformDisplayName} Explorer`)
            .trim()
            .slice(0, 60);
        const rawDescription = (
            ext.Description ??
            matchedBrandKit?.fields?.Description ??
            'Enterprise AI Browser Agent with multi-app context braiding and guided playbooks.'
        ).trim();
        const description = (
            rawDescription.length >= 10
                ? rawDescription
                : 'Enterprise AI Browser Agent with multi-app context braiding and guided playbooks.'
        ).slice(0, 132);
        const sidePanelHeaderTitle = (ext.SidePanelHeaderTitle ?? extensionName).trim().slice(0, 96);
        const tagline = (ext.Tagline ?? ext.SidePanelHeaderTitle ?? extensionName).trim().slice(0, 96);
        const assistantDisplayName = (ext.AssistantDisplayName ?? shortName).trim().slice(0, 32);

        const defaultConnectableMatches = this.deriveDefaultExternallyConnectableMatches(
            slug,
            ext.DefaultPortalUrl,
            ext.DefaultServerUrl
        );
        const defaultFirefoxId = this.deriveDefaultFirefoxExtensionId(slug, ext.DefaultPortalUrl);
        const defaultSafariBundleId = this.deriveDefaultSafariBundleId(slug, ext.DefaultPortalUrl);

        const profileCandidate: ExtensionBrandProfile = {
            BrandSlug: slug,
            BrandName: extensionName.slice(0, 45),
            ShortName: shortName,
            Version: ext.Version ?? '6.3.0',
            Description: description,
            AssistantDisplayName: assistantDisplayName,
            AgentTabLabel: (ext.AgentTabLabel ?? 'Agent').trim().slice(0, 32),
            SidePanelHeaderTitle: sidePanelHeaderTitle,
            PortalDisplayName: portalDisplayName,
            PlatformDisplayName: platformDisplayName,
            HeaderLogoUrl: ext.HeaderLogoUrl ?? undefined,
            Tagline: tagline.length >= 2 ? tagline : extensionName.slice(0, 96),
            DefaultServerUrl: ext.DefaultServerUrl ?? 'http://localhost:4000/graphql',
            DefaultPortalUrl: ext.DefaultPortalUrl ?? undefined,
            DefaultAuthProvider: ext.DefaultAuthProvider ?? 'msal',
            OAuthProviders: ext.OAuthProviders ? [...ext.OAuthProviders] : undefined,
            UseChromeIdentityRedirect: ext.UseChromeIdentityRedirect ?? true,
            PrivacyPolicyURL: ext.PrivacyPolicyURL ?? undefined,
            SupportURL: ext.SupportURL ?? undefined,
            HomepageURL: ext.HomepageURL ?? undefined,
            MinimumChromeVersion: ext.MinimumChromeVersion ?? undefined,
            RunPrivacyMode: ext.RunPrivacyMode ?? 'EphemeralPayload',
            KeyboardShortcut: ext.KeyboardShortcut ?? 'Ctrl+Shift+M',
            FirefoxExtensionID: ext.FirefoxExtensionID ?? defaultFirefoxId,
            SafariBundleIdentifier: ext.SafariBundleIdentifier ?? defaultSafariBundleId,
            SupportedBrowsers: ext.SupportedBrowsers ?? ['chrome', 'edge', 'firefox', 'safari'],
            BrandKitID: matchedBrandKit?.primaryKey?.ID ?? (brandKitRef || undefined),
            ...(ext.DistributionFlavor ? { DistributionFlavor: ext.DistributionFlavor } : {}),
            DefaultControlBackend: ext.DefaultControlBackend ?? 'content-script',
            IncludeDebuggerPermission:
                ext.DistributionFlavor === 'public-cws'
                    ? ext.AllowDebuggerCDP === true
                    : ext.AllowDebuggerCDP !== false,
            ...(typeof ext.IncludeOffscreenPermission === 'boolean'
                ? { IncludeOffscreenPermission: ext.IncludeOffscreenPermission }
                : {}),
            HostPermissions:
                Array.isArray(ext.HostPermissions) &&
                (ext.HostPermissions.length > 0 || ext.DistributionFlavor === 'public-cws')
                    ? [...ext.HostPermissions]
                    : ['<all_urls>'],
            ...(ext.OptionalHostPermissions && ext.OptionalHostPermissions.length > 0
                ? { OptionalHostPermissions: [...ext.OptionalHostPermissions] }
                : {}),
            ExternallyConnectableMatches:
                ext.ExternallyConnectableMatches && ext.ExternallyConnectableMatches.length > 0
                    ? [...ext.ExternallyConnectableMatches]
                    : defaultConnectableMatches,
            BlockedDomains: ext.BlockedDomains
                ? [...ext.BlockedDomains]
                : ['*.1password.com', '*.lastpass.com', '*.bitwarden.com', '*.dashlane.com'],
            ...(ext.SourceIconSvgPath ? { SourceIconSvgPath: ext.SourceIconSvgPath } : {}),
            ...(ext.EnabledContextProviders && ext.EnabledContextProviders.length > 0
                ? { EnabledContextProviders: [...ext.EnabledContextProviders] }
                : {}),
            ThemeSeeds: {
                primary: primaryHex,
                accent: accentHex,
                tertiary: tertiaryHex,
                neutralChroma: 0.25,
                vibrancy: 1,
                radius: 8,
                depth: 1,
                fontFamily: bodyFont,
                fontFamilyMono: monoFont,
            },
            Icons: {
                Icon16: 'icons/icon-16.png',
                Icon32: 'icons/icon-32.png',
                Icon48: 'icons/icon-48.png',
                Icon128: 'icons/icon-128.png',
            },
        };

        return ValidateExtensionBrandProfile(profileCandidate);
    }

    /**
     * Stamp a browser-specific Manifest V3 `manifest.json` object from a validated {@link ExtensionBrandProfile}.
     * Delegates to {@link BuildManifestForBrowser} while preserving full backward compatibility.
     */
    public StampManifest(
        profile: ExtensionBrandProfile,
        targetBrowser: BrowserTarget = 'chrome',
        options?: BuildManifestForBrowserOptions
    ): StampedExtensionManifest {
        return this.BuildManifestForBrowser(profile, targetBrowser, options);
    }

    /**
     * Validates and derives the single sanitized effective {@link ExtensionBrandProfile} used across
     * `manifest.json`, `brand-config.json`, `brand-config.js`, `content-script.js`, and `service-worker.js`.
     *
     * Under Decision D3 (`ProductionStoreMode === true` or `DistributionFlavor === 'public-cws'`):
     * - Requires `PrivacyPolicyURL` and `SupportURL` when `ProductionStoreMode === true`.
     * - Strips all loopback origins under any scheme (`http`, `https`, `*`, etc.) from host permissions and
     *   `ExternallyConnectableMatches`.
     * - Moves broad host patterns (`<all_urls>` or host `*` with any port/path) to `OptionalHostPermissions`.
     * - Forces `IncludeDebuggerPermission: false` and resets `DefaultControlBackend` to `'content-script'`.
     */
    public ResolveEffectiveBrandProfile(
        profile: ExtensionBrandProfile,
        options?: BuildManifestForBrowserOptions
    ): ExtensionBrandProfile {
        const validated = ValidateExtensionBrandProfile(profile);
        const productionStoreMode = options?.ProductionStoreMode === true;
        const isPublicCws = productionStoreMode || validated.DistributionFlavor === 'public-cws';
        const isEnterpriseMdm = !isPublicCws && validated.DistributionFlavor === 'enterprise-mdm';

        if (productionStoreMode && (!validated.PrivacyPolicyURL || !validated.SupportURL)) {
            throw new Error(
                'ProductionStoreMode requires both PrivacyPolicyURL and SupportURL to be set on the extension brand profile.'
            );
        }

        if (!isPublicCws) {
            if (!isEnterpriseMdm) {
                return validated;
            }
            return {
                ...validated,
                IncludeOffscreenPermission: validated.IncludeOffscreenPermission === true,
            };
        }

        const resolvedHosts = ResolvePublicCwsHostPermissions({
            HostPermissions: validated.HostPermissions,
            OptionalHostPermissions: validated.OptionalHostPermissions,
        });
        AssertNoBroadExternallyConnectableMatches(validated.ExternallyConnectableMatches);
        const connectableMatches = FilterLoopbackMatchPatterns(
            validated.ExternallyConnectableMatches
        );

        const sanitized: ExtensionBrandProfile = {
            ...validated,
            DistributionFlavor: 'public-cws',
            DefaultControlBackend: 'content-script',
            IncludeDebuggerPermission: false,
            IncludeOffscreenPermission: validated.IncludeOffscreenPermission === true,
            HostPermissions: resolvedHosts.HostPermissions,
            ExternallyConnectableMatches: connectableMatches,
        };
        if (resolvedHosts.OptionalHostPermissions && resolvedHosts.OptionalHostPermissions.length > 0) {
            sanitized.OptionalHostPermissions = resolvedHosts.OptionalHostPermissions;
        } else {
            delete sanitized.OptionalHostPermissions;
        }
        return sanitized;
    }

    /**
     * Builds a browser-specific Manifest V3 `manifest.json` object enforcing Decision D3 when
     * `options.ProductionStoreMode === true` or `profile.DistributionFlavor === 'public-cws'` / `'enterprise-mdm'`.
     *
     * Supports:
     * - `'chrome'` & `'edge'`: Chromium MV3 (`side_panel`, `background.service_worker`, optional `offscreen` & `debugger`)
     * - `'firefox'`: Firefox WebExtensions MV3 (`sidebar_action`, `background.scripts`, `browser_specific_settings.gecko`, no `debugger`)
     * - `'safari'`: Safari 17+ WebExtensions MV3 (`action.default_popup`, `background.service_worker`, no `debugger`)
     */
    public BuildManifestForBrowser(
        profile: ExtensionBrandProfile,
        targetBrowser: BrowserTarget = 'chrome',
        options?: BuildManifestForBrowserOptions
    ): StampedExtensionManifest {
        const validated = this.ResolveEffectiveBrandProfile(profile, options);
        const isPublicCws = validated.DistributionFlavor === 'public-cws';
        const isEnterpriseMdm = validated.DistributionFlavor === 'enterprise-mdm';
        const resolvedHosts = {
            HostPermissions: [...validated.HostPermissions],
            ...(validated.OptionalHostPermissions && validated.OptionalHostPermissions.length > 0
                ? { OptionalHostPermissions: [...validated.OptionalHostPermissions] }
                : {}),
        };
        const connectableMatches = [...validated.ExternallyConnectableMatches];
        const contentScripts =
            resolvedHosts.HostPermissions.length > 0
                ? [
                      {
                          matches: [...resolvedHosts.HostPermissions],
                          js: ['content-script.js'],
                          run_at: 'document_idle' as const,
                          all_frames: false,
                      },
                  ]
                : [];

        const iconsMap: Record<string, string> = {
            '16': validated.Icons.Icon16,
            '32': validated.Icons.Icon32,
            '48': validated.Icons.Icon48,
            '128': validated.Icons.Icon128,
        };
        const headerTitle = validated.SidePanelHeaderTitle ?? validated.BrandName;

        if (targetBrowser === 'firefox') {
            return this.buildFirefoxManifest(
                validated,
                headerTitle,
                iconsMap,
                resolvedHosts,
                contentScripts
            );
        }
        if (targetBrowser === 'safari') {
            return this.buildSafariManifest(
                validated,
                headerTitle,
                iconsMap,
                resolvedHosts,
                contentScripts,
                connectableMatches
            );
        }

        const includeOffscreen =
            isPublicCws || isEnterpriseMdm
                ? validated.IncludeOffscreenPermission === true
                : validated.IncludeOffscreenPermission !== false;
        const chromiumPermissions = ['sidePanel', 'activeTab', 'scripting', 'storage'];
        if (includeOffscreen) {
            chromiumPermissions.push('offscreen');
        }
        chromiumPermissions.push('tabs');
        if (validated.UseChromeIdentityRedirect !== false) {
            chromiumPermissions.push('identity');
        }

        const manifest: StampedExtensionManifest = {
            manifest_version: 3,
            name: validated.BrandName,
            short_name: validated.ShortName,
            version: validated.Version,
            description: validated.Description,
            permissions: chromiumPermissions,
            host_permissions: resolvedHosts.HostPermissions,
            ...(resolvedHosts.OptionalHostPermissions && resolvedHosts.OptionalHostPermissions.length > 0
                ? { optional_host_permissions: resolvedHosts.OptionalHostPermissions }
                : {}),
            background: {
                service_worker: 'service-worker.js',
                type: 'module',
            },
            side_panel: {
                default_path: 'sidepanel.html',
            },
            action: {
                default_title: `Open ${validated.ShortName}`,
            },
            content_scripts: contentScripts,
            ...(connectableMatches.length > 0
                ? { externally_connectable: { matches: connectableMatches } }
                : {}),
            ...(!isPublicCws ? { storage: { managed_schema: 'managed-schema.json' } } : {}),
            icons: iconsMap,
        };

        if (validated.HomepageURL) {
            manifest.homepage_url = validated.HomepageURL;
        }
        if (validated.MinimumChromeVersion) {
            manifest.minimum_chrome_version = validated.MinimumChromeVersion;
        }
        if (!isPublicCws && validated.IncludeDebuggerPermission) {
            manifest.optional_permissions = ['debugger'];
        }

        return manifest;
    }

    private buildFirefoxManifest(
        validated: ExtensionBrandProfile,
        headerTitle: string,
        iconsMap: Record<string, string>,
        resolvedHosts: { readonly HostPermissions: string[]; readonly OptionalHostPermissions?: string[] },
        contentScripts: StampedExtensionManifest['content_scripts']
    ): StampedExtensionManifest {
        const firefoxPermissions = ['activeTab', 'scripting', 'tabs', 'storage'];
        if (validated.UseChromeIdentityRedirect !== false) {
            firefoxPermissions.push('identity');
        }
        const ffManifest: StampedExtensionManifest = {
            manifest_version: 3,
            name: validated.BrandName,
            short_name: validated.ShortName,
            version: validated.Version,
            description: validated.Description,
            permissions: firefoxPermissions,
            host_permissions: resolvedHosts.HostPermissions,
            ...(resolvedHosts.OptionalHostPermissions && resolvedHosts.OptionalHostPermissions.length > 0
                ? { optional_host_permissions: resolvedHosts.OptionalHostPermissions }
                : {}),
            background: {
                scripts: ['service-worker.js'],
                type: 'module',
            },
            sidebar_action: {
                default_panel: 'sidepanel.html',
                default_title: headerTitle,
                default_icon: iconsMap,
            },
            action: {
                default_title: `Open ${validated.ShortName}`,
            },
            browser_specific_settings: {
                gecko: {
                    id:
                        validated.FirefoxExtensionID ||
                        this.deriveDefaultFirefoxExtensionId(
                            validated.BrandSlug,
                            validated.DefaultPortalUrl
                        ),
                    strict_min_version: '128.0',
                },
            },
            content_scripts: contentScripts,
            storage: {
                managed_schema: 'managed-schema.json',
            },
            icons: iconsMap,
        };
        if (validated.HomepageURL) {
            ffManifest.homepage_url = validated.HomepageURL;
        }
        return ffManifest;
    }

    private buildSafariManifest(
        validated: ExtensionBrandProfile,
        headerTitle: string,
        iconsMap: Record<string, string>,
        resolvedHosts: { readonly HostPermissions: string[]; readonly OptionalHostPermissions?: string[] },
        contentScripts: StampedExtensionManifest['content_scripts'],
        connectableMatches: string[]
    ): StampedExtensionManifest {
        const safariManifest: StampedExtensionManifest = {
            manifest_version: 3,
            name: validated.BrandName,
            short_name: validated.ShortName,
            version: validated.Version,
            description: validated.Description,
            permissions: ['activeTab', 'scripting', 'tabs', 'storage'],
            host_permissions: resolvedHosts.HostPermissions,
            ...(resolvedHosts.OptionalHostPermissions && resolvedHosts.OptionalHostPermissions.length > 0
                ? { optional_host_permissions: resolvedHosts.OptionalHostPermissions }
                : {}),
            background: {
                service_worker: 'service-worker.js',
                type: 'module',
            },
            action: {
                default_title: headerTitle,
                default_popup: 'sidepanel.html',
                default_icon: iconsMap,
            },
            content_scripts: contentScripts,
            ...(connectableMatches.length > 0
                ? { externally_connectable: { matches: connectableMatches } }
                : {}),
            icons: iconsMap,
        };
        if (validated.HomepageURL) {
            safariManifest.homepage_url = validated.HomepageURL;
        }
        return safariManifest;
    }

    /**
     * Builds the Chromium enterprise MDM policy schema (`managed-schema.json`) declaring
     * `LockedServerUrl`, `AllowedServerUrls`, `LockedSupportPermissionCeiling`,
     * `LockedExposureCeiling`, and `TenantOrganizationID`.
     */
    public BuildManagedSchema(): ChromiumManagedPolicySchema {
        return {
            type: 'object',
            properties: {
                LockedServerUrl: {
                    type: 'string',
                    title: 'Locked Server URL',
                    description: 'Enterprise-enforced API endpoint URL overriding user and brand defaults.',
                },
                AllowedServerUrls: {
                    type: 'array',
                    title: 'Allowed Server URLs',
                    description: 'Allowlist of enterprise API server URLs permitted for extension sign-in.',
                    items: { type: 'string' },
                },
                LockedSupportPermissionCeiling: {
                    type: 'string',
                    title: 'Locked Support Permission Ceiling',
                    description: 'Maximum SupportPermissionLadder tier allowed by enterprise MDM policy.',
                    enum: ['Disabled', 'SeeOnly', 'CoBrowseHighlight', 'ActWithApproval', 'ActSupervised'],
                },
                LockedExposureCeiling: {
                    type: 'string',
                    title: 'Locked Channel Exposure Ceiling',
                    description: 'Maximum Channels v2 perception exposure permitted on managed devices.',
                    enum: ['none', 'state', 'pixels'],
                },
                TenantOrganizationID: {
                    type: 'string',
                    title: 'Tenant Organization ID',
                    description: 'Enterprise tenant organization identifier bound to managed sessions.',
                },
            },
        };
    }

    /**
     * Build a complete unpacked MV3 Extension directory and optional `.zip` archive
     * for the specified brand profile and target browser (`chrome`, `edge`, `firefox`, or `safari`).
     */
    public BuildBrandedExtension(
        options: BuildBrandedExtensionOptions
    ): BuildBrandedExtensionResult {
        const targetBrowser: BrowserTarget = options.TargetBrowser ?? 'chrome';
        const rawProfile =
            typeof options.BrandSource === 'string'
                ? this.LoadBrandProfileFromFile(options.BrandSource)
                : ValidateExtensionBrandProfile(options.BrandSource);
        const profile = this.ResolveEffectiveBrandProfile(rawProfile, {
            ProductionStoreMode: options.ProductionStoreMode,
        });

        const brandSourceDir = options.BrandSourceDir
            ? path.resolve(options.BrandSourceDir)
            : typeof options.BrandSource === 'string'
              ? path.dirname(path.resolve(options.BrandSource))
              : null;

        const outputRoot = path.resolve(options.OutputRootDir);
        const unpackedDir = options.IncludeBrowserSubdir
            ? path.join(outputRoot, profile.BrandSlug, targetBrowser)
            : path.join(outputRoot, profile.BrandSlug);
        fs.mkdirSync(unpackedDir, { recursive: true });

        // 1. Derive Theme CSS via @memberjunction/theme-engine
        const theme = this.hydrator.HydrateFromBrandProfile(profile);
        const stylesheetPath = path.join(unpackedDir, 'brand-theme.css');
        fs.writeFileSync(stylesheetPath, theme.StylesheetCss, 'utf8');

        // 2. Stamp browser-specific manifest.json
        const manifest = this.BuildManifestForBrowser(profile, targetBrowser, {
            ProductionStoreMode: options.ProductionStoreMode,
        });
        const manifestPath = path.join(unpackedDir, 'manifest.json');
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

        // 2b. Emit Chromium enterprise MDM managed-schema.json
        const managedSchemaPath = path.join(unpackedDir, 'managed-schema.json');
        fs.writeFileSync(
            managedSchemaPath,
            JSON.stringify(this.BuildManagedSchema(), null, 2) + '\n',
            'utf8'
        );

        // 2c. Emit safari-extension-metadata.json for Safari target
        let safariMetadataPath: string | null = null;
        if (targetBrowser === 'safari') {
            const safariMetadata: SafariExtensionMetadata = {
                BundleIdentifier:
                    profile.SafariBundleIdentifier ||
                    this.deriveDefaultSafariBundleId(profile.BrandSlug, profile.DefaultPortalUrl),
                ExtensionName: profile.BrandName,
                ShortName: profile.ShortName,
                Version: profile.Version,
                XcodeConverterCommand: 'xcrun safari-web-extension-converter .',
            };
            safariMetadataPath = path.join(unpackedDir, 'safari-extension-metadata.json');
            fs.writeFileSync(safariMetadataPath, JSON.stringify(safariMetadata, null, 2) + '\n', 'utf8');
        }

        // 3. Emit self-contained MV3 runtime scripts + compiled standalone Angular 21 Side Panel app
        const legacySidePanelScript = path.join(unpackedDir, 'sidepanel.js');
        if (fs.existsSync(legacySidePanelScript)) {
            fs.rmSync(legacySidePanelScript, { force: true });
        }
        this.copyCompiledSidePanelApp(unpackedDir);

        fs.writeFileSync(
            path.join(unpackedDir, 'brand-config.json'),
            JSON.stringify(profile, null, 2) + '\n',
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'brand-config.js'),
            this.generateBrandConfigScript(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'content-script.js'),
            this.generateContentScriptBundle(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'service-worker.js'),
            this.generateServiceWorkerBundle(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'sidepanel.html'),
            this.generateSidePanelHtml(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'offscreen.html'),
            `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>${this.escapeHtml(profile.ShortName)} Offscreen Audio Daemon</title></head><body><script type="module" src="offscreen-audio.js"></script></body></html>\n`,
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'offscreen-audio.js'),
            this.generateOffscreenAudioScript(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'mj-audio-worklets.js'),
            this.generateAudioWorkletsScript(),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'mic-permission.html'),
            this.generateMicPermissionHtml(profile),
            'utf8'
        );
        fs.writeFileSync(
            path.join(unpackedDir, 'mic-permission.js'),
            this.generateMicPermissionScript(),
            'utf8'
        );

        // 4. Copy or generate icons and relative header logo assets
        const currentBuildGeneratedAssets = this.ensureBrandIcons(unpackedDir, brandSourceDir, profile);
        this.ensureHeaderLogoAsset(unpackedDir, brandSourceDir, profile, currentBuildGeneratedAssets);

        // 5. Create deterministic .zip archive if requested
        let zipPath: string | null = null;
        if (options.CreateZipArchive !== false) {
            const zipSuffix = options.IncludeBrowserSubdir ? `-${targetBrowser}-${profile.Version}` : `-${profile.Version}`;
            zipPath = path.join(outputRoot, `${profile.BrandSlug}${zipSuffix}.zip`);
            this.createZipArchiveFromDirectory(unpackedDir, zipPath);
        }

        return {
            TargetBrowser: targetBrowser,
            BrandProfile: profile,
            Manifest: manifest,
            Theme: theme,
            UnpackedDir: unpackedDir,
            ManifestPath: manifestPath,
            StylesheetPath: stylesheetPath,
            SafariMetadataPath: safariMetadataPath,
            ManagedSchemaPath: managedSchemaPath,
            ZipPath: zipPath,
        };
    }

    /**
     * Build a brand profile across multiple browsers (`chrome`, `edge`, `firefox`, `safari`),
     * emitting `<OutputRootDir>/<BrandSlug>/<browser>/` and `<BrandSlug>-<browser>-<Version>.zip`.
     */
    public BuildMultiBrowserExtension(
        options: BuildMultiBrowserExtensionOptions
    ): Record<BrowserTarget, BuildBrandedExtensionResult> {
        const profile =
            typeof options.BrandSource === 'string'
                ? this.LoadBrandProfileFromFile(options.BrandSource)
                : ValidateExtensionBrandProfile(options.BrandSource);

        const browsers: BrowserTarget[] =
            options.TargetBrowsers && options.TargetBrowsers.length > 0
                ? options.TargetBrowsers
                : profile.SupportedBrowsers && profile.SupportedBrowsers.length > 0
                  ? profile.SupportedBrowsers
                  : ['chrome', 'edge', 'firefox', 'safari'];

        const brandSourceDir = options.BrandSourceDir
            ? path.resolve(options.BrandSourceDir)
            : typeof options.BrandSource === 'string'
              ? path.dirname(path.resolve(options.BrandSource))
              : undefined;

        const results = {} as Record<BrowserTarget, BuildBrandedExtensionResult>;
        for (const browser of browsers) {
            results[browser] = this.BuildBrandedExtension({
                BrandSource: profile,
                BrandSourceDir: brandSourceDir,
                OutputRootDir: options.OutputRootDir,
                TargetBrowser: browser,
                IncludeBrowserSubdir: true,
                CreateZipArchive: options.CreateZipArchive,
                ProductionStoreMode: options.ProductionStoreMode,
            });
        }
        return results;
    }

    /**
     * Build an extension brand directly from `mj-sync` metadata rows (`<MetadataDir>/app-agent-settings/`
     * + `<MetadataDir>/brand-kits/`), optionally across multiple browser targets.
     */
    public BuildFromMetadata(options: BuildFromMetadataOptions): BuildFromMetadataResult {
        const profile = this.LoadBrandProfileFromMetadata(options);
        const metadataAssetRoot = options.BrandSourceDir
            ? path.resolve(options.BrandSourceDir)
            : path.resolve(options.MetadataDir);
        const browsers: BrowserTarget[] =
            options.TargetBrowsers && options.TargetBrowsers.length > 0
                ? options.TargetBrowsers
                : options.TargetBrowser
                  ? [options.TargetBrowser]
                  : ['chrome'];

        const multiBrowser = browsers.length > 1;
        const browserResults: Partial<Record<BrowserTarget, BuildBrandedExtensionResult>> = {};
        let primaryResult: BuildBrandedExtensionResult | null = null;

        for (const browser of browsers) {
            const built = this.BuildBrandedExtension({
                BrandSource: profile,
                BrandSourceDir: metadataAssetRoot,
                OutputRootDir: options.OutputRootDir,
                TargetBrowser: browser,
                IncludeBrowserSubdir: multiBrowser,
                CreateZipArchive: options.CreateZipArchive,
                ProductionStoreMode: options.ProductionStoreMode,
            });
            browserResults[browser] = built;
            if (!primaryResult) {
                primaryResult = built;
            }
        }

        return {
            BrandProfile: primaryResult!.BrandProfile,
            PrimaryResult: primaryResult!,
            BrowserResults: browserResults,
        };
    }

    private readMetadataRecordsFromDir<TRecord>(dirPath: string): TRecord[] {
        if (!fs.existsSync(dirPath)) {
            return [];
        }
        const entries = fs.readdirSync(dirPath).filter((f) => f.endsWith('.json') && f !== '.mj-sync.json');
        const records: TRecord[] = [];
        for (const file of entries) {
            const fullPath = path.join(dirPath, file);
            const raw = fs.readFileSync(fullPath, 'utf8');
            const parsed: unknown = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                records.push(...(parsed as TRecord[]));
            } else if (parsed && typeof parsed === 'object') {
                records.push(parsed as TRecord);
            }
        }
        return records;
    }

    private resolveContainedSourceIconPath(
        resolvedBrandSourceDir: string | null,
        sourceIconSvgPath: string | undefined
    ): string | null {
        if (!sourceIconSvgPath) {
            return null;
        }
        const normalizedRel = ValidateExtensionRelativeAssetPath(
            sourceIconSvgPath,
            'BrandProfile.SourceIconSvgPath'
        );
        if (!resolvedBrandSourceDir) {
            throw new Error(
                `BrandProfile.SourceIconSvgPath "${sourceIconSvgPath}" cannot be resolved without BrandSourceDir or a file-backed BrandSource.`
            );
        }
        const realSourceDir = fs.realpathSync(resolvedBrandSourceDir);
        const candidatePath = path.resolve(realSourceDir, ...normalizedRel.split('/'));
        if (!fs.existsSync(candidatePath) || !fs.statSync(candidatePath).isFile()) {
            throw new Error(`BrandProfile.SourceIconSvgPath file not found: ${candidatePath}`);
        }
        const realCandidate = fs.realpathSync(candidatePath);
        const dirPrefix = realSourceDir.endsWith(path.sep) ? realSourceDir : `${realSourceDir}${path.sep}`;
        if (!realCandidate.startsWith(dirPrefix)) {
            throw new Error(
                `BrandProfile.SourceIconSvgPath "${sourceIconSvgPath}" resolves outside the brand source directory.`
            );
        }
        return realCandidate;
    }

    private ensureBrandIcons(
        unpackedDir: string,
        brandSourceDir: string | null,
        profile: ExtensionBrandProfile
    ): Set<string> {
        const generatedInCurrentBuild = new Set<string>();
        const resolvedUnpackedDir = path.resolve(unpackedDir);
        const resolvedBrandSourceDir = brandSourceDir ? path.resolve(brandSourceDir) : null;
        const resolvedSourceSvgPath = this.resolveContainedSourceIconPath(
            resolvedBrandSourceDir,
            profile.SourceIconSvgPath
        );
        const iconSpecs: Array<{ key: string; relPath: string; size: 16 | 32 | 48 | 128 }> = [
            { key: 'Icon16', relPath: profile.Icons.Icon16, size: 16 },
            { key: 'Icon32', relPath: profile.Icons.Icon32, size: 32 },
            { key: 'Icon48', relPath: profile.Icons.Icon48, size: 48 },
            { key: 'Icon128', relPath: profile.Icons.Icon128, size: 128 },
        ];

        for (const spec of iconSpecs) {
            const normalizedRel = ValidateExtensionRelativeAssetPath(
                spec.relPath,
                `BrandProfile.Icons.${spec.key}`
            );
            const segments = normalizedRel.split('/');
            const targetPath = path.resolve(resolvedUnpackedDir, ...segments);
            const relFromUnpacked = path.relative(resolvedUnpackedDir, targetPath);
            if (relFromUnpacked.startsWith('..') || path.isAbsolute(relFromUnpacked)) {
                throw new Error(
                    `BrandProfile.Icons.${spec.key} "${spec.relPath}" resolves outside the unpacked extension directory.`
                );
            }
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });

            let copiedFromSource = false;
            if (resolvedBrandSourceDir) {
                const candidateSrc = path.resolve(resolvedBrandSourceDir, ...segments);
                const relFromSource = path.relative(resolvedBrandSourceDir, candidateSrc);
                if (relFromSource.startsWith('..') || path.isAbsolute(relFromSource)) {
                    throw new Error(
                        `BrandProfile.Icons.${spec.key} "${spec.relPath}" resolves outside the brand source directory.`
                    );
                }
                if (fs.existsSync(candidateSrc) && fs.statSync(candidateSrc).isFile()) {
                    fs.copyFileSync(candidateSrc, targetPath);
                    copiedFromSource = true;
                }
            }
            if (!copiedFromSource) {
                const rasterized = resolvedSourceSvgPath
                    ? RasterizeBrandSourceToPng(
                          resolvedSourceSvgPath,
                          spec.size,
                          profile.ThemeSeeds.primary,
                          profile.ThemeSeeds.accent
                      )
                    : RasterizeBrandIconPng(
                          spec.size,
                          profile.ThemeSeeds.primary,
                          profile.ThemeSeeds.accent
                      );
                fs.writeFileSync(targetPath, rasterized);
                generatedInCurrentBuild.add(normalizedRel);
            }
        }
        return generatedInCurrentBuild;
    }

    private ensureHeaderLogoAsset(
        unpackedDir: string,
        brandSourceDir: string | null,
        profile: ExtensionBrandProfile,
        generatedInCurrentBuild: ReadonlySet<string>
    ): void {
        const rawLogo = profile.HeaderLogoUrl?.trim();
        if (!rawLogo) {
            return;
        }
        if (/^(?:https?:|data:|chrome-extension:)/i.test(rawLogo)) {
            return;
        }
        if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(rawLogo)) {
            throw new Error(`BrandProfile.HeaderLogoUrl "${rawLogo}" uses an unsupported URI scheme.`);
        }

        const normalizedRel = rawLogo.replace(/^(?:\.\/)+/, '');
        const segments = normalizedRel.split('/');
        if (
            !normalizedRel ||
            rawLogo.startsWith('/') ||
            rawLogo.includes('\\') ||
            segments.some((seg) => seg === '' || seg === '.' || seg === '..')
        ) {
            throw new Error(
                `BrandProfile.HeaderLogoUrl "${rawLogo}" must be a valid extension-relative path without path traversal.`
            );
        }

        const targetPath = path.join(unpackedDir, ...segments);
        const generatedThisBuild =
            generatedInCurrentBuild.has(normalizedRel) &&
            fs.existsSync(targetPath) &&
            fs.statSync(targetPath).isFile();

        if (!brandSourceDir) {
            if (generatedThisBuild) {
                return;
            }
            if (fs.existsSync(targetPath)) {
                fs.rmSync(targetPath, { force: true });
            }
            throw new Error(
                `BrandProfile.HeaderLogoUrl "${rawLogo}" cannot be packaged without a file-backed BrandSource directory.`
            );
        }

        const resolvedBase = path.resolve(brandSourceDir);
        const sourceAssetPath = path.resolve(resolvedBase, normalizedRel);
        const relFromBase = path.relative(resolvedBase, sourceAssetPath);
        if (relFromBase.startsWith('..') || path.isAbsolute(relFromBase)) {
            throw new Error(
                `BrandProfile.HeaderLogoUrl "${rawLogo}" resolves outside the brand source directory.`
            );
        }
        if (fs.existsSync(sourceAssetPath) && fs.statSync(sourceAssetPath).isFile()) {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.copyFileSync(sourceAssetPath, targetPath);
            return;
        }
        if (generatedThisBuild) {
            return;
        }
        if (fs.existsSync(targetPath)) {
            fs.rmSync(targetPath, { force: true });
        }
        throw new Error(
            `BrandProfile.HeaderLogoUrl source asset not found: "${sourceAssetPath}".`
        );
    }

    private escapeHtml(value: string): string {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    private sanitizeJsComment(value: string): string {
        return value
            .replace(/[\r\n\u2028\u2029\x00-\x1f\x7f]/g, ' ')
            .replace(/\*\//g, '* /')
            .trim();
    }

    private deriveDefaultExternallyConnectableMatches(
        slug: string,
        defaultPortalUrl?: string | null,
        defaultServerUrl?: string | null
    ): string[] {
        if (slug === 'mj-copilot') {
            return ['https://*.memberjunction.com/*', 'http://localhost:*/*'];
        }
        const candidates = [defaultPortalUrl, defaultServerUrl];
        const derived: string[] = [];
        for (const rawUrl of candidates) {
            if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
                continue;
            }
            try {
                const parsed = new URL(rawUrl.trim());
                if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                    const pattern = `${parsed.origin}/*`;
                    if (!derived.includes(pattern)) {
                        derived.push(pattern);
                    }
                    break;
                }
            } catch {
                // Ignore unparseable fallback URL
            }
        }
        if (derived.length > 0) {
            return derived;
        }
        return ['http://localhost:*/*'];
    }

    private deriveDefaultFirefoxExtensionId(slug: string, defaultPortalUrl?: string | null): string {
        if (slug === 'mj-copilot') {
            return 'mj-copilot@memberjunction.org';
        }
        const safeSlug = slug.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'extension';
        if (typeof defaultPortalUrl === 'string' && defaultPortalUrl.trim()) {
            try {
                const host = new URL(defaultPortalUrl.trim()).hostname.toLowerCase();
                if (host && host.includes('.')) {
                    return `${safeSlug}@${host}`;
                }
            } catch {
                // Fall through to slug-derived domain
            }
        }
        return `${safeSlug}@${safeSlug}.extension.local`;
    }

    private deriveDefaultSafariBundleId(slug: string, defaultPortalUrl?: string | null): string {
        if (slug === 'mj-copilot') {
            return 'org.memberjunction.mj-copilot.extension';
        }
        const safeSlug = slug.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'extension';
        if (typeof defaultPortalUrl === 'string' && defaultPortalUrl.trim()) {
            try {
                const host = new URL(defaultPortalUrl.trim()).hostname.toLowerCase();
                const parts = host.split('.').filter(Boolean);
                if (parts.length >= 2) {
                    const reversed = [...parts].reverse().map((p) => p.replace(/[^a-z0-9]/g, '')).filter(Boolean);
                    if (reversed.length >= 2) {
                        return `${reversed.join('.')}.${safeSlug}.extension`;
                    }
                }
            } catch {
                // Fall through to slug-derived bundle ID
            }
        }
        return `com.${safeSlug}.extension`;
    }

    /**
     * Emits the deterministic Chrome MV3 `externally_connectable` match-pattern checker
     * shared by both `content-script.js` and `service-worker.js`.
     */
    private buildExternallyConnectableMatcherSource(): string {
        return `  function matchWildcard(pattern, candidate) {
    const pat = String(pattern || '').toLowerCase();
    const str = String(candidate || '').toLowerCase();
    if (pat === '*') return true;
    const parts = pat.split('*');
    if (parts.length === 1) return str === pat;
    let pos = 0;
    if (parts[0].length > 0) {
      if (!str.startsWith(parts[0])) return false;
      pos = parts[0].length;
    }
    const last = parts[parts.length - 1];
    const endLimit = last.length > 0 ? str.length - last.length : str.length;
    if (endLimit < pos) return false;
    if (last.length > 0 && !str.endsWith(last)) return false;
    for (let i = 1; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (!seg) continue;
      const idx = str.indexOf(seg, pos);
      if (idx === -1 || idx + seg.length > endLimit) return false;
      pos = idx + seg.length;
    }
    return true;
  }

  function matchesExternallyConnectable(rawUrl, patterns) {
    const trimmedUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmedUrl || !Array.isArray(patterns) || patterns.length === 0) return false;
    let parsedUrl;
    try {
      parsedUrl = new URL(trimmedUrl);
    } catch {
      return false;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return false;
    const urlScheme = parsedUrl.protocol.slice(0, -1).toLowerCase();
    const urlHost = parsedUrl.hostname.toLowerCase();
    const urlPort = parsedUrl.port;
    const effectiveUrlPort = urlPort || (urlScheme === 'https' ? '443' : '80');
    const urlPathAndQuery = parsedUrl.pathname + parsedUrl.search;

    for (let i = 0; i < patterns.length; i++) {
      const rawPattern = patterns[i];
      if (typeof rawPattern !== 'string') continue;
      const pattern = rawPattern.trim();
      if (!pattern || pattern === '<all_urls>') continue;
      const m = /^(https?|\\*):\\/\\/([^/:]+)(?::(\\d+|\\*))?(\\/.*)$/i.exec(pattern);
      if (!m) continue;
      const patScheme = m[1].toLowerCase();
      const patHost = m[2].toLowerCase();
      const patPort = m[3] || '';
      const patPath = m[4];
      if (patScheme !== '*' && patScheme !== urlScheme) continue;
      if (patHost === '*') continue;
      let hostMatched = false;
      if (patHost.startsWith('*.')) {
        const suffix = patHost.slice(2);
        if (!suffix || !suffix.includes('.') || suffix.includes('*')) continue;
        hostMatched = urlHost === suffix || urlHost.endsWith('.' + suffix);
      } else if (!patHost.includes('*')) {
        hostMatched = urlHost === patHost;
      }
      if (!hostMatched) continue;
      if (patPort === '*') {
        // wildcard port matches any port
      } else if (patPort.length > 0) {
        if (effectiveUrlPort !== patPort) continue;
      } else if (urlPort.length > 0) {
        const defaultPort = urlScheme === 'https' ? '443' : '80';
        if (urlPort !== defaultPort) continue;
      }
      if (patPath === '/*' || matchWildcard(patPath, urlPathAndQuery)) {
        return true;
      }
    }
    return false;
  }`;
    }

    /**
     * Generate a self-contained MV3 `content-script.js` bundle that runs natively inside Chromium
     * tabs, sets readiness markers, runs `INTERACTIVITYPROBE`, enforces `SensitivePageGuard`
     * blocked domains & password/CC/OTP/textarea masking, renders XSS-safe Shadow-DOM Coach-Marks
     * (`#mj-ext-coach-mark-host`), accepts extension-internal commands over `chrome.runtime.onMessage`,
     * and attaches portal handoff DOM listeners ONLY on origins matching `ExternallyConnectableMatches`.
     */
    private generateContentScriptBundle(profile: ExtensionBrandProfile): string {
        const mergedBlockedDomains = Array.from(
            new Set([...DEFAULT_BLOCKED_DOMAINS, ...profile.BlockedDomains])
        );
        const safeCommentSlug = this.sanitizeJsComment(profile.BrandSlug);
        const safeCommentVersion = this.sanitizeJsComment(profile.Version);
        return `// Manifest V3 content script bundle for brand "${safeCommentSlug}" (${safeCommentVersion})
(() => {
  const IS_TOP_FRAME = (typeof window !== 'undefined' && window === window.top);
  // Never run in third-party ad/tracker iframes (e.g. LinkedIn tscp-serving/dtag ad frames)
  if (!IS_TOP_FRAME) {
    return;
  }

  // Idempotency guard: prevent duplicate onMessage listeners / double-clicks when
  // manifest content_scripts and chrome.scripting.executeScript both inject this file.
  const BRAND_SLUG = ${JSON.stringify(profile.BrandSlug)};
  const GUARD_KEY = '__MJ_EXT_CONTENT_SCRIPT_LOADED__';
  if (typeof window !== 'undefined' && window[GUARD_KEY] === BRAND_SLUG) {
    return;
  }
  if (typeof window !== 'undefined') {
    window[GUARD_KEY] = BRAND_SLUG;
  }
  const EXTENSION_VERSION = ${JSON.stringify(profile.Version)};
  const ASSISTANT_NAME = ${JSON.stringify(profile.AssistantDisplayName)};
  const DEFAULT_PORTAL_URL = ${JSON.stringify(profile.DefaultPortalUrl ?? '')};
  const DEFAULT_SERVER_URL = ${JSON.stringify(profile.DefaultServerUrl ?? '')};
  const REDACTED_SENTINEL = ${JSON.stringify(REDACTED_SENTINEL)};
  const BLOCKED_DOMAINS = ${JSON.stringify(mergedBlockedDomains)};
  const EXTERNALLY_CONNECTABLE_MATCHES = ${JSON.stringify(profile.ExternallyConnectableMatches)};
  const PORTAL_HANDOFF_COMMANDS = new Set([
    'MJ_EXT_PING',
    'MJ_EXT_SESSION_HANDOFF',
    'MJ_EXT_START_SHARED_DAEMON',
    'MJ_EXT_LAUNCH_PLAYBOOK'
  ]);
  const PRIMARY_COLOR = ${JSON.stringify(profile.ThemeSeeds.primary)};

${this.buildExternallyConnectableMatcherSource()}

  function isDomainBlocked(rawUrl) {
    const raw = typeof rawUrl === 'string' ? rawUrl.trim().toLowerCase() : '';
    if (!raw) return true;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return true;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return true;
    }
    const host = (parsed.hostname || '').toLowerCase();
    if (!host || !/^[a-z0-9.-]+$/.test(host)) {
      return true;
    }
    for (let i = 0; i < BLOCKED_DOMAINS.length; i++) {
      let cleanPattern = String(BLOCKED_DOMAINS[i] || '').trim().toLowerCase();
      if (cleanPattern.startsWith('*://')) cleanPattern = cleanPattern.slice(4);
      else if (cleanPattern.startsWith('https://')) cleanPattern = cleanPattern.slice(8);
      else if (cleanPattern.startsWith('http://')) cleanPattern = cleanPattern.slice(7);
      const slashIdx = cleanPattern.indexOf('/');
      if (slashIdx >= 0) cleanPattern = cleanPattern.slice(0, slashIdx);
      if (!cleanPattern) continue;
      if (matchWildcard(cleanPattern, host)) return true;
      if (cleanPattern.startsWith('*.')) {
        const apex = cleanPattern.slice(2);
        if (apex && matchWildcard(apex, host)) return true;
      }
    }
    return false;
  }

  const INTERACTIVE_SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
    '[role="tab"]', '[role="menuitem"]', '[role="switch"]', '[role="combobox"]',
    '[role="option"]', '[role="textbox"]', '[contenteditable=""]', '[contenteditable="true"]',
    '[role="separator"]', '[onclick]', '[tabindex]'
  ].join(',');

  const INTERACTIVE_WITHOUT_TABINDEX = INTERACTIVE_SELECTOR
    .split(',')
    .filter(sel => sel !== '[tabindex]' && sel !== '[onclick]')
    .join(',');

  const SCOPE_ROLES = new Set([
    'group', 'region', 'dialog', 'alertdialog', 'navigation', 'main', 'form',
    'table', 'grid', 'list', 'listbox', 'tabpanel', 'menu', 'toolbar',
    'banner', 'complementary', 'contentinfo', 'search', 'article'
  ]);
  const IMPLICIT_SCOPE_ROLE = {
    NAV: 'navigation', MAIN: 'main', FORM: 'form', DIALOG: 'dialog',
    TABLE: 'table', SECTION: 'region', ASIDE: 'complementary',
    HEADER: 'banner', FOOTER: 'contentinfo', UL: 'list', OL: 'list',
    ARTICLE: 'article', SEARCH: 'search'
  };

  function isSensitiveInput(el) {
    if (!el || typeof el.tagName !== 'string') return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    const type = ((el.getAttribute && el.getAttribute('type')) || el.type || 'text').toLowerCase();
    if (type === 'password') return true;
    const auto = ((el.getAttribute && el.getAttribute('autocomplete')) || '').trim().toLowerCase();
    if (auto) {
      const autoTokens = auto.split(/\\s+/).filter(Boolean);
      for (let i = 0; i < autoTokens.length; i++) {
        const tok = autoTokens[i];
        if (tok.startsWith('cc-') || tok === 'one-time-code' || tok === 'current-password' || tok === 'new-password' || tok.includes('password')) {
          return true;
        }
      }
    }
    const aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
    const placeholder = (el.getAttribute && el.getAttribute('placeholder')) || '';
    const nameId = ((el.name || (el.getAttribute && el.getAttribute('name')) || '') + ' ' + (el.id || '') + ' ' + aria + ' ' + placeholder).toLowerCase();
    return /\\b(password|passcode|passphrase|one[-_]?time[-_]?code|otp|totp|2fa|mfa[-_]?code|cvv|cvc|card[-_]?number|cardnumber|cc[-_]?num|ssn|social[-_]?security|client[-_]?secret|api[-_]?secret|private[-_]?key|recovery[-_]?code|secret[-_]?key)\\b/.test(nameId);
  }

  function matchesChallengeRoute(rawUrl, pageTitle) {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      const pathname = parsed.pathname.toLowerCase();
      if (host === 'login.microsoftonline.com') return true;
      if (host === 'accounts.google.com' && pathname.startsWith('/v3/signin')) return true;
      const segments = pathname.split('/').filter(Boolean);
      const challengeSegments = new Set(['login', 'signin', 'sign-in', 'mfa', '2fa', 'two-factor', 'totp', 'webauthn', 'passkey']);
      if (segments.some(seg => challengeSegments.has(seg))) return true;
      if ((segments.includes('oauth') || segments.includes('oauth2')) && segments.includes('authorize')) {
        return true;
      }
    } catch {}
    const titleLower = String(pageTitle || '').toLowerCase();
    if (/\\b(sign in|log in|two-factor authentication|multi-factor authentication|verify your identity|enter verification code)\\b/.test(titleLower)) {
      return true;
    }
    return false;
  }

  function isElementRenderedVisible(el) {
    if (!el || el.hidden) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
    }
    if (typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      // Treat non-zero boxes as visible; preserve visibility in layout-less DOMs (e.g. jsdom) when no ancestor hides it
      if (rect && rect.width === 0 && rect.height === 0) {
        let cur = el;
        while (cur && cur !== document.documentElement) {
          if (cur.hidden) return false;
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const st = window.getComputedStyle(cur);
            if (st.display === 'none' || st.visibility === 'hidden') return false;
          }
          cur = cur.parentElement;
        }
      }
    }
    return true;
  }

  function isCurrentPageAuthOrMfa() {
    const currentUrl = window.location ? window.location.href : '';
    const hasPasswordInput = Array.from(document.querySelectorAll(
      'input[type="password"], input[autocomplete~="current-password"], input[autocomplete~="new-password"], textarea[autocomplete~="current-password"], textarea[autocomplete~="new-password"]'
    )).some(isElementRenderedVisible);
    const hasOtpInput = Array.from(document.querySelectorAll(
      'input[autocomplete~="one-time-code"], textarea[autocomplete~="one-time-code"]'
    )).some(isElementRenderedVisible);
    return hasPasswordInput || hasOtpInput || matchesChallengeRoute(currentUrl, document.title || '');
  }

  function collectSafeVisibleText() {
    if (!document.body) return '';
    let fullText = '';
    if (typeof document.createTreeWalker === 'function') {
      const parts = [];
      const walker = document.createTreeWalker(document.body, 4);
      let node = walker.nextNode();
      while (node) {
        const parentEl = node.parentElement;
        if (parentEl) {
          const tag = (parentEl.tagName || '').toLowerCase();
          const isIgnored = tag === 'script' || tag === 'style' || tag === 'noscript';
          const closestField = typeof parentEl.closest === 'function' ? parentEl.closest('input, textarea') : null;
          const isSensitiveHost = isSensitiveInput(parentEl) || (closestField && isSensitiveInput(closestField));
          if (!isIgnored && !isSensitiveHost) {
            const chunk = String(node.nodeValue || '').trim();
            if (chunk) parts.push(chunk);
          }
        }
        node = walker.nextNode();
      }
      fullText = parts.join(' ');
    } else {
      fullText = String(document.body.innerText || '').trim();
    }
    if (fullText) {
      const secrets = [];
      document.querySelectorAll('input, textarea').forEach((fieldEl) => {
        if (!isSensitiveInput(fieldEl)) return;
        const secretVal = String(fieldEl.value || '').trim();
        if (secretVal.length >= 4) {
          secrets.push(secretVal);
        }
      });
      const uniqueSorted = Array.from(new Set(secrets)).sort((a, b) => b.length - a.length);
      for (let i = 0; i < uniqueSorted.length; i++) {
        const secretVal = uniqueSorted[i];
        if (fullText.includes(secretVal)) {
          fullText = fullText.split(secretVal).join(REDACTED_SENTINEL);
        }
      }
    }
    return fullText.trim().slice(0, 12000);
  }

  function probeInteractiveElements() {
    if (isDomainBlocked(window.location ? window.location.href : '')) {
      return [];
    }
    const xpathOf = (node) => {
      const segments = [];
      let el = node;
      while (el && el.nodeType === 1 && el !== document.documentElement) {
        let index = 1;
        let sib = el.previousElementSibling;
        while (sib) {
          if (sib.tagName === el.tagName) index++;
          sib = sib.previousElementSibling;
        }
        segments.unshift(el.tagName.toLowerCase() + '[' + index + ']');
        el = el.parentElement;
      }
      return '/html/' + segments.join('/');
    };

    const roleOf = (el) => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === 'a') return 'link';
      if (tag === 'button' || tag === 'summary') return 'button';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        const t = (el.getAttribute('type') || el.type || 'text').toLowerCase();
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'button' || t === 'submit' || t === 'reset') return 'button';
        return 'textbox';
      }
      return tag;
    };

    const nameOf = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim();
      const labelledby = el.getAttribute('aria-labelledby');
      if (labelledby) {
        const ref = document.getElementById(labelledby);
        if (ref && ref.textContent) return ref.textContent.trim();
      }
      if (el.id) {
        const escaped = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
          ? CSS.escape(el.id)
          : el.id.replace(/["\\\\]/g, '\\\\$&');
        const lbl = document.querySelector('label[for="' + escaped + '"]');
        if (lbl && lbl.textContent) return lbl.textContent.trim();
      }
      const placeholder = el.getAttribute('placeholder');
      if (placeholder) return placeholder.trim();
      const title = el.getAttribute('title');
      if (title) return title.trim();
      const tagLowerForName = (el.tagName || '').toLowerCase();
      if (tagLowerForName === 'input' || tagLowerForName === 'textarea' || isSensitiveInput(el)) {
        return '';
      }
      const text = el.innerText || el.textContent || '';
      return text.trim().slice(0, 120);
    };

    const regionName = (node) => {
      const label = node.getAttribute('aria-label');
      if (label && label.trim()) return label.trim();
      const labelledBy = node.getAttribute('aria-labelledby');
      if (!labelledBy) return '';
      return labelledBy
        .split(' ')
        .filter(Boolean)
        .map(id => document.getElementById(id))
        .map(n => (n && n.textContent ? n.textContent.trim() : ''))
        .filter(Boolean)
        .join(' ')
        .trim();
    };

    const scopeOf = (el) => {
      let node = el.parentElement;
      while (node && node !== document.body) {
        const role = (node.getAttribute('role') || IMPLICIT_SCOPE_ROLE[node.tagName] || '').trim().toLowerCase();
        if (role && SCOPE_ROLES.has(role)) {
          const name = regionName(node);
          if (name) return role + ':' + name;
        }
        node = node.parentElement;
      }
      return '';
    };

    const results = [];
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const seen = new Set();

    document.querySelectorAll(INTERACTIVE_SELECTOR).forEach((el) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.getAttribute && el.getAttribute('type') === 'hidden') return;
      if (el.getAttribute('tabindex') === '-1' && !el.hasAttribute('onclick') && !el.matches(INTERACTIVE_WITHOUT_TABINDEX)) return;
      const style = window.getComputedStyle(el);
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return;
      } else if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
        return;
      }
      if (style.pointerEvents === 'none') return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      if (rect.bottom < -vh || rect.top > vh * 2 || rect.right < -vw || rect.left > vw * 2) return;

      const elementIndex = results.length;
      try {
        el.setAttribute('data-mj-cu-index', String(elementIndex));
      } catch {}

      const tagLower = (el.tagName || '').toLowerCase();
      const isFormValue = tagLower === 'input' || tagLower === 'textarea' || tagLower === 'select';
      const rawVal = isFormValue ? String(el.value || '') : undefined;
      const safeVal = isSensitiveInput(el) && rawVal ? REDACTED_SENTINEL : rawVal;
      const scope = scopeOf(el);
      const scrollable = (el.scrollHeight > el.clientHeight + 4) &&
        (style.overflowY === 'auto' || style.overflowY === 'scroll');

      results.push({
        Index: elementIndex,
        Role: roleOf(el),
        Name: nameOf(el),
        Selector: 'xpath=' + xpathOf(el),
        Scope: scope || undefined,
        Value: safeVal,
        TagName: tagLower,
        InputType: tagLower === 'input' ? ((el.getAttribute('type') || el.type || 'text').toLowerCase()) : undefined,
        Autocomplete: el.getAttribute('autocomplete') || undefined,
        ElementId: el.id || undefined,
        ElementName: el.getAttribute('name') || undefined,
        Scrollable: scrollable,
        BoundingBox: {
          XMin: Math.round(rect.left),
          YMin: Math.round(rect.top),
          XMax: Math.round(rect.left + rect.width),
          YMax: Math.round(rect.top + rect.height)
        },
        Disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
      });
    });
    return results;
  }

  function extractPageState(payload) {
    const currentUrl = window.location ? window.location.href : '';
    if (isDomainBlocked(currentUrl)) {
      return {
        Success: false,
        ErrorCode: 'domain_blocked',
        ErrorMessage: 'Page inspection is blocked by SensitivePageGuard policy.'
      };
    }
    const openGraph = {};
    const metaTags = {};
    document.querySelectorAll('meta').forEach((m) => {
      const content = (m.getAttribute('content') || '').trim();
      if (!content) return;
      const prop = (m.getAttribute('property') || '').trim();
      const name = (m.getAttribute('name') || '').trim();
      if (prop) {
        const lowerProp = prop.toLowerCase();
        openGraph[prop] = content;
        openGraph[lowerProp] = content;
        if (lowerProp.startsWith('og:')) {
          openGraph[lowerProp.slice(3)] = content;
        }
      }
      if (name) {
        metaTags[name] = content;
        metaTags[name.toLowerCase()] = content;
      }
    });
    const schemaOrg = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        const parsed = JSON.parse(s.textContent || '');
        if (Array.isArray(parsed)) {
          parsed.forEach((item) => {
            if (item && typeof item === 'object') schemaOrg.push(item);
          });
        } else if (parsed && typeof parsed === 'object') {
          schemaOrg.push(parsed);
        }
      } catch {}
    });
    const rawHost = (window.location.hostname || '').toLowerCase();
    const hostnameRoot = rawHost.startsWith('www.') ? rawHost.slice(4) : rawHost;
    const isAuthOrMfa = isCurrentPageAuthOrMfa();

    // Extract rich LinkedIn & Organization signals directly from the live DOM
    const h1El = document.querySelector('main h1, h1.text-heading-xlarge, h1');
    let h1Text = h1El ? (h1El.innerText || h1El.textContent || '').trim() : '';
    const headlineEl = document.querySelector('.pv-text-details__left-panel .text-body-medium, main .text-body-medium.break-words, [data-generated-suggestion-target]');
    let headlineText = headlineEl ? (headlineEl.innerText || headlineEl.textContent || '').trim() : '';
    const locationEl = document.querySelector('.pv-text-details__left-panel .text-body-small.inline, main span.text-body-small.inline');
    let locationText = locationEl ? (locationEl.innerText || locationEl.textContent || '').trim() : '';

    if (currentUrl.includes('linkedin.com/in/')) {
      const mainEl = document.querySelector('main') || document.body;
      const lines = (mainEl ? (mainEl.innerText || '') : '')
        .split('\\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const contactInfoIdx = lines.findIndex((l) => l.includes('Contact info'));
      if (contactInfoIdx >= 0) {
        const inlineLocPart = lines[contactInfoIdx]
          .split('Contact info')[0]
          .replace(/[·•|-]+\\s*$/, '')
          .trim();
        let locIdx = contactInfoIdx;
        if (inlineLocPart) {
          if (!locationText) {
            locationText = inlineLocPart;
          }
        } else {
          for (let j = contactInfoIdx - 1; j >= 0; j--) {
            const candidate = lines[j].replace(/[·•|-]+\\s*$/, '').trim();
            if (candidate && candidate !== '·' && candidate !== '•') {
              locIdx = j;
              if (!locationText) {
                locationText = candidate;
              }
              break;
            }
          }
        }
        const above = lines
          .slice(0, locIdx)
          .map((l) => l.replace(/\\s*[·•]\\s*(1st|2nd|3rd\\+?)$/i, '').trim())
          .filter(
            (l) =>
              l.length > 1 &&
              l !== '·' &&
              l !== '•' &&
              !/^\\(?(he\\/him|she\\/her|they\\/them|he\\/they|she\\/they)\\)?$/i.test(l) &&
              !/^\\+\\s*\\d+\\s*more$/i.test(l) &&
              !/^(1st|2nd|3rd\\+?)$/i.test(l),
          );
        if (above.length >= 1 && !headlineText) {
          headlineText = above[above.length - 1];
        }
        if (above.length >= 2 && !h1Text) {
          h1Text = above[above.length - 2];
        }
      }
      if (!h1Text && document.title && !/^(\\(?\\d+\\)?\\s*)?Feed\\b/i.test(document.title)) {
        const titleName = document.title
          .replace(/^\\(\\d+\\)\\s*/, '')
          .split('|')[0]
          .split(' - ')[0]
          .trim();
        if (titleName && titleName.toLowerCase() !== 'linkedin') {
          h1Text = titleName;
        }
      }
    }

    const rawVisibleText = isAuthOrMfa ? '' : collectSafeVisibleText();
    const capturedSignals = isAuthOrMfa
      ? {}
      : {
          FullUrl: currentUrl,
          HostnameRoot: hostnameRoot,
          PrimaryHeading: h1Text,
          Headline: headlineText,
          Location: locationText
        };

    if (!isAuthOrMfa && payload) {
      let requestedSignals = [];
      if (Array.isArray(payload.SignalSelectors)) {
        requestedSignals = payload.SignalSelectors;
      } else if (typeof payload.SignalSelectorsJson === 'string' && payload.SignalSelectorsJson.trim()) {
        try {
          const parsedSignals = JSON.parse(payload.SignalSelectorsJson);
          if (Array.isArray(parsedSignals)) {
            requestedSignals = parsedSignals;
          }
        } catch {}
      }
      const maxSignals = Math.min(requestedSignals.length, 32);
      const secretValues = [];
      if (maxSignals > 0 && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('input, textarea').forEach((fieldEl) => {
          if (!isSensitiveInput(fieldEl)) return;
          const secretVal = String(fieldEl.value || '').trim();
          if (secretVal.length >= 4) {
            secretValues.push(secretVal);
          }
        });
      }
      const sortedSecrets = Array.from(new Set(secretValues)).sort((a, b) => b.length - a.length);
      for (let idx = 0; idx < maxSignals; idx++) {
        const desc = requestedSignals[idx];
        if (!desc || typeof desc.Selector !== 'string' || !desc.Selector.trim()) continue;
        const selector = desc.Selector.trim();
        const source = desc.Source || 'DomCssSelector';
        const attr = typeof desc.Attribute === 'string' ? desc.Attribute.trim() : '';
        const logicalKey = typeof desc.Key === 'string' ? desc.Key.trim() : '';
        let matchedEl = null;
        try {
          if (source === 'DomXPath') {
            matchedEl = resolveSelector(
              selector.startsWith('xpath=') || selector.startsWith('/') ? selector : 'xpath=' + selector
            );
          } else {
            matchedEl = document.querySelector(selector);
          }
        } catch {
          matchedEl = null;
        }
        if (!matchedEl) continue;
        const closestInput = typeof matchedEl.closest === 'function' ? matchedEl.closest('input, textarea') : null;
        if (isSensitiveInput(matchedEl) || (closestInput && isSensitiveInput(closestInput))) {
          continue;
        }
        let extractedVal = '';
        if (attr) {
          extractedVal = typeof matchedEl.getAttribute === 'function'
            ? String(matchedEl.getAttribute(attr) || '').trim()
            : '';
        } else {
          const tagLower = (matchedEl.tagName || '').toLowerCase();
          if (tagLower === 'input' || tagLower === 'textarea' || tagLower === 'select') {
            extractedVal = String(matchedEl.value || '').trim();
          } else {
            let hasSensitiveChild = false;
            if (typeof matchedEl.querySelectorAll === 'function') {
              const fields = matchedEl.querySelectorAll('input, textarea');
              for (let f = 0; f < fields.length; f++) {
                if (isSensitiveInput(fields[f])) {
                  hasSensitiveChild = true;
                  break;
                }
              }
            }
            if (hasSensitiveChild && typeof document.createTreeWalker === 'function') {
              const parts = [];
              const walker = document.createTreeWalker(matchedEl, 4);
              let tNode = walker.nextNode();
              while (tNode) {
                const pEl = tNode.parentElement;
                const pField = pEl && typeof pEl.closest === 'function' ? pEl.closest('input, textarea') : null;
                if (pEl && !isSensitiveInput(pEl) && !(pField && isSensitiveInput(pField))) {
                  const chunk = String(tNode.nodeValue || '').trim();
                  if (chunk) parts.push(chunk);
                }
                tNode = walker.nextNode();
              }
              extractedVal = parts.join(' ').trim();
            } else {
              extractedVal = String(matchedEl.innerText || matchedEl.textContent || '').trim();
            }
          }
        }
        if (!extractedVal) continue;
        for (let s = 0; s < sortedSecrets.length; s++) {
          if (extractedVal.includes(sortedSecrets[s])) {
            extractedVal = extractedVal.split(sortedSecrets[s]).join(REDACTED_SENTINEL);
          }
        }
        const clipped = extractedVal.slice(0, 500);
        if (attr) {
          capturedSignals[selector + '@' + attr] = clipped;
        } else {
          capturedSignals[selector] = clipped;
        }
        if (logicalKey && !(logicalKey in capturedSignals)) {
          capturedSignals[logicalKey] = clipped;
        }
      }
    }

    return {
      Url: currentUrl,
      Title: document.title || '',
      Hostname: rawHost,
      ViewportWidth: window.innerWidth || 1280,
      ViewportHeight: window.innerHeight || 800,
      InteractiveElements: probeInteractiveElements(),
      VisibleTextExcerpt: rawVisibleText,
      OpenGraph: isAuthOrMfa ? {} : openGraph,
      SchemaOrgEntities: isAuthOrMfa ? [] : schemaOrg,
      MetaTags: isAuthOrMfa ? {} : metaTags,
      CapturedSignals: isAuthOrMfa ? {} : capturedSignals,
      IsAuthOrMfaScreen: isAuthOrMfa,
      ActiveBackend: 'content-script',
      BrandSlug: BRAND_SLUG,
      CapturedAtIso: new Date().toISOString()
    };
  }

  function extractSecretValue(req) {
    const currentUrl = window.location ? window.location.href : '';
    if (isDomainBlocked(currentUrl)) {
      return {
        Success: false,
        ErrorCode: 'domain_blocked',
        SecretValue: null,
        ErrorMessage: 'Secret extraction is blocked by SensitivePageGuard policy.'
      };
    }
    const selector = req && typeof req.Selector === 'string' ? req.Selector : '';
    const el = resolveSelector(selector);
    if (!el) {
      return { Success: true, SecretValue: null };
    }
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      const v = String(el.value || '').trim();
      return { Success: true, SecretValue: v || null };
    }
    const text = String((el.getAttribute && el.getAttribute('data-secret-value')) || el.textContent || '').trim();
    return { Success: true, SecretValue: text || null };
  }

  function resolveSelector(selector) {
    if (!selector) return null;
    if (selector.startsWith('xpath=') || selector.startsWith('/')) {
      const expr = selector.startsWith('xpath=') ? selector.slice(6) : selector;
      const res = document.evaluate(expr, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      return res.singleNodeValue;
    }
    return document.querySelector(selector);
  }

  function resolveTarget(req) {
    if (req.Selector) {
      const direct = resolveSelector(req.Selector);
      if (direct) return direct;
    }
    const targetIdx = typeof req.Index === 'number' ? req.Index : (typeof req.ElementIndex === 'number' ? req.ElementIndex : undefined);
    if (typeof targetIdx === 'number') {
      const byAttr = document.querySelector('[data-mj-cu-index="' + targetIdx + '"]');
      if (byAttr) return byAttr;
      const list = probeInteractiveElements();
      const entry = list.find(e => e.Index === targetIdx);
      if (entry) return resolveSelector(entry.Selector);
    }
    return null;
  }

  function highlightElement(req) {
    if (isDomainBlocked(window.location ? window.location.href : '')) {
      return { Success: false, ErrorCode: 'domain_blocked', ErrorMessage: 'Highlight is blocked by SensitivePageGuard policy.' };
    }
    const target = resolveTarget(req);
    if (!target) {
      return { Success: false, ErrorMessage: 'Target element not found for selector: ' + (req.Selector || req.Index) };
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', inline: 'center' });
    }
    const rect = target.getBoundingClientRect();
    let host = document.getElementById('mj-ext-coach-mark-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'mj-ext-coach-mark-host';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      document.body.appendChild(host);
    }
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    const highlightId = String(req.HighlightId || ('mj-cm-' + Date.now()));
    host.setAttribute('data-active-highlight-id', highlightId);
    host.setAttribute('data-target-top', String(Math.round(rect.top)));
    host.setAttribute('data-target-left', String(Math.round(rect.left)));
    host.setAttribute('data-target-width', String(Math.round(rect.width)));
    host.setAttribute('data-target-height', String(Math.round(rect.height)));

    // Build Shadow-DOM overlay exclusively with createElement + textContent (zero innerHTML XSS)
    while (shadow.firstChild) {
      shadow.removeChild(shadow.firstChild);
    }

    const styleEl = document.createElement('style');
    styleEl.textContent = [
      '.mj-spotlight-ring {',
      '  position: fixed;',
      '  top: ' + Math.max(0, rect.top - 4) + 'px;',
      '  left: ' + Math.max(0, rect.left - 4) + 'px;',
      '  width: ' + (rect.width + 8) + 'px;',
      '  height: ' + (rect.height + 8) + 'px;',
      '  border: 3px solid var(--mj-brand-primary, ' + PRIMARY_COLOR + ');',
      '  border-radius: 8px;',
      '  box-shadow: 0 0 0 4px color-mix(in srgb, var(--mj-brand-primary, ' + PRIMARY_COLOR + ') 25%, transparent);',
      '  pointer-events: none;',
      '  box-sizing: border-box;',
      '}',
      '.mj-spotlight-callout {',
      '  position: fixed;',
      '  top: ' + Math.min((window.innerHeight || 800) - 60, rect.bottom + 10) + 'px;',
      '  left: ' + Math.max(8, rect.left) + 'px;',
      '  background: var(--mj-brand-primary, ' + PRIMARY_COLOR + ');',
      '  color: var(--mj-brand-on-primary, CanvasText);',
      '  padding: 8px 12px;',
      '  border-radius: 8px;',
      '  font-family: system-ui, -apple-system, sans-serif;',
      '  font-size: 12px;',
      '  font-weight: 600;',
      '  pointer-events: none;',
      '}'
    ].join('\\n');
    shadow.appendChild(styleEl);

    const ringEl = document.createElement('div');
    ringEl.className = 'mj-spotlight-ring';
    ringEl.id = highlightId;
    ringEl.setAttribute('data-highlight-id', highlightId);
    shadow.appendChild(ringEl);

    const calloutEl = document.createElement('div');
    calloutEl.className = 'mj-spotlight-callout';
    if (req.StepBadge) {
      const badgeEl = document.createElement('span');
      badgeEl.className = 'mj-step-badge';
      badgeEl.textContent = String(req.StepBadge) + ': ';
      calloutEl.appendChild(badgeEl);
    }
    const labelEl = document.createElement('span');
    labelEl.className = 'mj-callout-label';
    labelEl.textContent = req.Label ? String(req.Label) : '';
    calloutEl.appendChild(labelEl);
    shadow.appendChild(calloutEl);

    return {
      Success: true,
      BackendUsed: 'content-script',
      EscalatedToDebugger: false,
      Data: {
        HighlightId: highlightId,
        BoundingBox: {
          Top: rect.top,
          Left: rect.left,
          Width: rect.width,
          Height: rect.height
        }
      }
    };
  }

  function clearHighlights() {
    const host = document.getElementById('mj-ext-coach-mark-host');
    if (host) host.remove();
    return { Success: true, BackendUsed: 'content-script', EscalatedToDebugger: false, Data: { ClearedCount: 1 } };
  }

  function clickElement(req) {
    if (isDomainBlocked(window.location ? window.location.href : '')) {
      return { Success: false, ErrorCode: 'domain_blocked', ErrorMessage: 'Click is blocked by SensitivePageGuard policy.' };
    }
    if (isCurrentPageAuthOrMfa()) {
      return { Success: false, ErrorCode: 'auth_screen_paused', ErrorMessage: 'Click is paused on login/MFA screens by SensitivePageGuard policy.' };
    }
    const target = resolveTarget(req);
    if (!target) {
      return { Success: false, ErrorMessage: 'Element not found for click' };
    }
    target.click();
    return {
      Success: true,
      BackendUsed: 'content-script',
      EscalatedToDebugger: false,
      Data: { Selector: req.Selector, Healed: false }
    };
  }

  function fillInput(req) {
    if (isDomainBlocked(window.location ? window.location.href : '')) {
      return { Success: false, ErrorCode: 'domain_blocked', ErrorMessage: 'FillInput is blocked by SensitivePageGuard policy.' };
    }
    if (isCurrentPageAuthOrMfa()) {
      return { Success: false, ErrorCode: 'auth_screen_paused', ErrorMessage: 'FillInput is paused on login/MFA screens by SensitivePageGuard policy.' };
    }
    const target = resolveTarget(req);
    if (!target) {
      return { Success: false, ErrorMessage: 'Input element not found' };
    }
    target.focus();
    target.value = req.Value || '';
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    if (req.PressEnter) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      const form = target.closest('form');
      if (form && typeof form.submit === 'function') {
        form.submit();
      }
    }
    return {
      Success: true,
      BackendUsed: 'content-script',
      EscalatedToDebugger: false,
      Data: { Selector: req.Selector, Healed: false }
    };
  }

  function scrollPage(req) {
    if (isDomainBlocked(window.location ? window.location.href : '')) {
      return { Success: false, ErrorCode: 'domain_blocked', ErrorMessage: 'Scroll is blocked by SensitivePageGuard policy.' };
    }
    if (isCurrentPageAuthOrMfa()) {
      return { Success: false, ErrorCode: 'auth_screen_paused', ErrorMessage: 'Scroll is paused on login/MFA screens by SensitivePageGuard policy.' };
    }
    const amount = typeof req.AmountPx === 'number' && Number.isFinite(req.AmountPx) ? req.AmountPx : 400;
    const dir = typeof req.Direction === 'string' ? req.Direction.toLowerCase() : 'down';
    const dx = dir === 'right' ? amount : dir === 'left' ? -amount : 0;
    const dy = dir === 'down' ? amount : dir === 'up' ? -amount : 0;
    if (req.Selector) {
      const container = resolveSelector(req.Selector);
      if (container && typeof container.scrollBy === 'function') {
        container.scrollBy(dx, dy);
        return {
          Success: true,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
          Data: { ScrollX: dx, ScrollY: dy }
        };
      }
    }
    if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') {
      window.scrollBy(dx, dy);
    }
    return {
      Success: true,
      BackendUsed: 'content-script',
      EscalatedToDebugger: false,
      Data: { ScrollX: dx, ScrollY: dy }
    };
  }

  // SECURITY (P0-1 & CWS Compliance): Evaluate portal origin allowlist BEFORE touching page DOM.
  // NEVER stamp data-mj-extension-* attributes onto <html> of arbitrary third-party websites —
  // ONLY expose the portal readiness handshake and main-world bridge on origins explicitly
  // authorized in EXTERNALLY_CONNECTABLE_MATCHES.
  const currentPageHref = (typeof window !== 'undefined' && window.location && window.location.href) || '';
  const IS_ALLOWED_PORTAL_ORIGIN = matchesExternallyConnectable(currentPageHref, EXTERNALLY_CONNECTABLE_MATCHES);

  function ensureReadyAttributes() {
    if (!IS_ALLOWED_PORTAL_ORIGIN) {
      return;
    }
    if (document.documentElement) {
      if (document.documentElement.getAttribute('data-mj-extension-content-script') !== 'ready') {
        document.documentElement.setAttribute('data-mj-extension-content-script', 'ready');
      }
      if (document.documentElement.getAttribute('data-mj-extension-brand') !== BRAND_SLUG) {
        document.documentElement.setAttribute('data-mj-extension-brand', BRAND_SLUG);
      }
      if (document.documentElement.getAttribute('data-mj-extension-assistant') !== ASSISTANT_NAME) {
        document.documentElement.setAttribute('data-mj-extension-assistant', ASSISTANT_NAME);
      }
    }
  }

  function isFreshJwtToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const payload = JSON.parse(atob(padded));
      if (payload && typeof payload.exp === 'number') {
        return payload.exp * 1000 > Date.now() + 15000;
      }
      return true;
    } catch {
      return true;
    }
  }

  function extractMjHostSession() {
    let idToken = '';
    let fallbackToken = '';
    let graphQLUrl = '';
    let conversationId = (document.documentElement && document.documentElement.getAttribute('data-mj-active-conversation-id')) || '';
    let sessionId = (document.documentElement && document.documentElement.getAttribute('data-mj-active-session-id')) || '';

    try {
      const urlObj = new URL(window.location.href);
      if (!conversationId) {
        conversationId = urlObj.searchParams.get('conversationId') || urlObj.searchParams.get('ConversationID') || '';
      }
      const directTokenSources = [
        typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('mj_local_dev_token') : '',
        typeof localStorage !== 'undefined' ? localStorage.getItem('mj_local_dev_token') : '',
        typeof localStorage !== 'undefined' ? localStorage.getItem('mj_local_auth_token') : '',
        typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('mj_local_auth_token') : '',
        typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('mj_magic_link_token') : '',
        typeof localStorage !== 'undefined' ? localStorage.getItem('mj_magic_link_token') : '',
      ];
      for (const candidateToken of directTokenSources) {
        if (candidateToken && candidateToken.split('.').length === 3) {
          if (isFreshJwtToken(candidateToken)) {
            idToken = candidateToken;
            break;
          } else if (!fallbackToken) {
            fallbackToken = candidateToken;
          }
        }
      }
      if (!idToken && typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i) || '';
          const rawVal = localStorage.getItem(key) || '';
          if (!rawVal) continue;
          if (rawVal.includes('"credentialType":"IdToken"')) {
            try {
              const parsed = JSON.parse(rawVal);
              if (parsed && typeof parsed.secret === 'string' && parsed.secret.split('.').length === 3) {
                if (isFreshJwtToken(parsed.secret)) {
                  idToken = parsed.secret;
                  break;
                } else if (!fallbackToken) {
                  fallbackToken = parsed.secret;
                }
              }
            } catch {}
          } else if (key.startsWith('@@auth0spajs@@')) {
            try {
              const parsed = JSON.parse(rawVal);
              const candidate = parsed && parsed.body && (parsed.body.id_token || parsed.body.access_token);
              if (typeof candidate === 'string' && candidate.split('.').length === 3) {
                if (isFreshJwtToken(candidate)) {
                  idToken = candidate;
                  break;
                } else if (!fallbackToken) {
                  fallbackToken = candidate;
                }
              }
            } catch {}
          }
        }
      }
      if (!idToken && fallbackToken) {
        idToken = fallbackToken;
      }
      if (!graphQLUrl && DEFAULT_PORTAL_URL && DEFAULT_SERVER_URL) {
        try {
          if (new URL(DEFAULT_PORTAL_URL).origin === window.location.origin) {
            graphQLUrl = DEFAULT_SERVER_URL;
          }
        } catch {}
      }
      if (!graphQLUrl && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        const portNum = Number(window.location.port || '0');
        if (portNum >= 4201 && portNum <= 4299) {
          graphQLUrl = 'http://' + window.location.hostname + ':' + String(portNum - 200) + '/graphql';
        } else if (portNum === 4200) {
          graphQLUrl = 'http://' + window.location.hostname + ':4000/graphql';
        }
      }
    } catch {}

    return {
      Success: true,
      HasHostSession: Boolean(idToken || conversationId || sessionId),
      IdToken: idToken || null,
      GraphQLUrl: graphQLUrl || null,
      ConversationID: conversationId || null,
      LastSessionID: sessionId || null,
      Origin: window.location.origin,
      Url: window.location.href
    };
  }

  function resumeConversationInHost(payload) {
    const convId = payload && payload.ConversationID ? String(payload.ConversationID) : '';
    if (!convId) {
      return { Success: false, ErrorMessage: 'ConversationID is required.' };
    }
    if (document.documentElement) {
      document.documentElement.setAttribute('data-mj-active-conversation-id', convId);
    }
    document.dispatchEvent(new CustomEvent('mj-ext-resume-conversation', {
      detail: {
        ConversationID: convId,
        MessageID: payload && payload.MessageID ? String(payload.MessageID) : undefined
      }
    }));
    return { Success: true, ConversationID: convId };
  }

  async function handlePortalHandoffCommand(commandType, p) {
    const defaultPrivacyMode = ${JSON.stringify(profile.RunPrivacyMode ?? 'EphemeralPayload')};
    const resolvedPrivacyMode = (p && (p.RunPrivacyMode === 'Standard' || p.RunPrivacyMode === 'EphemeralPayload'))
      ? p.RunPrivacyMode
      : defaultPrivacyMode;
    const normalizedHandoff = Object.assign({}, p || {}, { RunPrivacyMode: resolvedPrivacyMode });
    if (commandType === 'MJ_EXT_START_SHARED_DAEMON') {
      normalizedHandoff.Topology = 'topology-a-shared-daemon';
    }
    const activeTopology = normalizedHandoff.Topology || 'topology-a-shared-daemon';
    const zeroBlipGuaranteed = activeTopology === 'topology-a-shared-daemon';
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return {
        Accepted: false,
        ActiveTopology: activeTopology,
        ZeroBlipGuaranteed: false,
        ExtensionVersion: EXTENSION_VERSION,
        BrandSlug: BRAND_SLUG,
        RunPrivacyMode: resolvedPrivacyMode,
        ErrorMessage: 'Extension runtime messaging is unavailable.'
      };
    }
    try {
      const workerRes = await chrome.runtime.sendMessage({
        Type: commandType,
        Payload: normalizedHandoff
      });
      if (!workerRes || workerRes.Accepted !== true) {
        return {
          Accepted: false,
          ActiveTopology: activeTopology,
          ZeroBlipGuaranteed: false,
          ExtensionVersion: EXTENSION_VERSION,
          BrandSlug: BRAND_SLUG,
          RunPrivacyMode: resolvedPrivacyMode,
          ErrorMessage: workerRes && (workerRes.ErrorMessage || workerRes.Error)
            ? String(workerRes.ErrorMessage || workerRes.Error)
            : 'Extension worker rejected or failed to acknowledge session handoff.'
        };
      }
      return {
        Accepted: true,
        ActiveTopology: activeTopology,
        ZeroBlipGuaranteed: workerRes.ZeroBlipGuaranteed === true || zeroBlipGuaranteed,
        ExtensionVersion: EXTENSION_VERSION,
        BrandSlug: BRAND_SLUG,
        RunPrivacyMode: resolvedPrivacyMode
      };
    } catch (err) {
      return {
        Accepted: false,
        ActiveTopology: activeTopology,
        ZeroBlipGuaranteed: false,
        ExtensionVersion: EXTENSION_VERSION,
        BrandSlug: BRAND_SLUG,
        RunPrivacyMode: resolvedPrivacyMode,
        ErrorMessage: err && err.message ? String(err.message) : String(err)
      };
    }
  }

  function handleCommand(cmd) {
    ensureReadyAttributes();
    const p = cmd.Payload || {};
    switch (cmd.Type) {
      case 'MJ_CS_GET_PAGE_STATE':
        return extractPageState(p);
      case 'MJ_CS_HIGHLIGHT_ELEMENT':
        return highlightElement(p);
      case 'MJ_CS_CLEAR_HIGHLIGHTS':
        return clearHighlights();
      case 'MJ_CS_CLICK_ELEMENT':
        return clickElement(p);
      case 'MJ_CS_FILL_INPUT':
        return fillInput(p);
      case 'MJ_CS_SCROLL':
        return scrollPage(p);
      case 'MJ_CS_EXTRACT_SECRET_VALUE':
        return extractSecretValue(p);
      case 'MJ_CS_GET_MJ_HOST_SESSION':
        return extractMjHostSession();
      case 'MJ_CS_RESUME_CONVERSATION':
        return resumeConversationInHost(p);
      case 'MJ_EXT_PING':
        return {
          Installed: true,
          Version: EXTENSION_VERSION,
          BrandSlug: BRAND_SLUG,
          ActiveTopology: 'topology-a-shared-daemon'
        };
      default:
        return { Success: false, ErrorMessage: 'Unknown command: ' + cmd.Type };
    }
  }

  if (IS_ALLOWED_PORTAL_ORIGIN) {
    ensureReadyAttributes();
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      const attrObserver = new MutationObserver(() => ensureReadyAttributes());
      attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-mj-extension-content-script', 'data-mj-extension-brand']
      });
    }
    // Forward live host portal conversation & realtime session updates (mj-ext-host-sync) to the extension
    document.addEventListener('mj-ext-host-sync', (ev) => {
      const detail = (ev && ev.detail) || {};
      const hostSession = extractMjHostSession();
      const defaultPrivacyMode = ${JSON.stringify(profile.RunPrivacyMode ?? 'EphemeralPayload')};
      const resolvedPrivacyMode = (detail.RunPrivacyMode === 'Standard' || detail.RunPrivacyMode === 'EphemeralPayload')
        ? detail.RunPrivacyMode
        : defaultPrivacyMode;
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({
          Type: 'MJ_EXT_HOST_SYNC',
          Payload: {
            ConversationID: detail.ConversationID || hostSession.ConversationID,
            LastSessionID: detail.LastSessionID || hostSession.LastSessionID,
            IdToken: hostSession.IdToken,
            GraphQLUrl: hostSession.GraphQLUrl,
            Origin: hostSession.Origin,
            RunPrivacyMode: resolvedPrivacyMode
          }
        }).catch(() => {});
      }
    });

    // Listen to custom DOM command events strictly for the 4 authorized portal handoff commands
    document.addEventListener('mj-ext-command', (ev) => {
      const detail = (ev && ev.detail) || {};
      const requestId = detail.RequestId || 'default';
      const cmdType = typeof detail.Type === 'string' ? detail.Type : '';

      if (!PORTAL_HANDOFF_COMMANDS.has(cmdType)) {
        document.dispatchEvent(new CustomEvent('mj-ext-response', {
          detail: {
            RequestId: requestId,
            Result: { Success: false, Error: 'unauthorized_command' }
          }
        }));
        return;
      }

      if (cmdType === 'MJ_EXT_PING') {
        document.dispatchEvent(new CustomEvent('mj-ext-response', {
          detail: {
            RequestId: requestId,
            Result: {
              Installed: true,
              Version: EXTENSION_VERSION,
              BrandSlug: BRAND_SLUG,
              ActiveTopology: 'topology-a-shared-daemon'
            }
          }
        }));
        return;
      }

      ensureReadyAttributes();
      handlePortalHandoffCommand(cmdType, detail.Payload || {}).then((result) => {
        document.dispatchEvent(new CustomEvent('mj-ext-response', {
          detail: { RequestId: requestId, Result: result }
        }));
      }).catch((err) => {
        document.dispatchEvent(new CustomEvent('mj-ext-response', {
          detail: {
            RequestId: requestId,
            Result: {
              Accepted: false,
              ZeroBlipGuaranteed: false,
              ExtensionVersion: EXTENSION_VERSION,
              BrandSlug: BRAND_SLUG,
              ErrorMessage: err && err.message ? String(err.message) : String(err)
            }
          }
        }));
      });
    });
  }

  // Only the top-level document frame should ever respond to extension-internal tab-level messages
  if (IS_TOP_FRAME && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      const expectedRuntimeId = chrome.runtime.id;
      if (expectedRuntimeId && (!sender || sender.id !== expectedRuntimeId || Boolean(sender.tab))) {
        sendResponse({ Success: false, Error: 'unauthorized_sender' });
        return false;
      }
      if (msg && PORTAL_HANDOFF_COMMANDS.has(msg.Type) && msg.Type !== 'MJ_EXT_PING') {
        ensureReadyAttributes();
        handlePortalHandoffCommand(msg.Type, msg.Payload || {}).then((result) => {
          sendResponse(result);
        }).catch((err) => {
          sendResponse({
            Accepted: false,
            ZeroBlipGuaranteed: false,
            ExtensionVersion: EXTENSION_VERSION,
            BrandSlug: BRAND_SLUG,
            ErrorMessage: err && err.message ? String(err.message) : String(err)
          });
        });
        return true;
      }
      if (msg && typeof msg.Type === 'string' && (msg.Type.startsWith('MJ_CS_') || msg.Type === 'MJ_EXT_PING')) {
        sendResponse(handleCommand(msg));
        return true;
      }
    });
  }
})();
`;
    }

    private generateServiceWorkerBundle(profile: ExtensionBrandProfile): string {
        const safeCommentSlug = this.sanitizeJsComment(profile.BrandSlug);
        const safeCommentVersion = this.sanitizeJsComment(profile.Version);
        return `// Manifest V3 service worker bundle for brand "${safeCommentSlug}" (${safeCommentVersion})
import './brand-config.js';
const hydratedBrandConfig = globalThis.__MJ_EXTENSION_BRAND_PROFILE__ || {};
const BRAND_SLUG = hydratedBrandConfig.BrandSlug || ${JSON.stringify(profile.BrandSlug)};
const EXTENSION_VERSION = hydratedBrandConfig.Version || ${JSON.stringify(profile.Version)};
const EXTERNALLY_CONNECTABLE_MATCHES = Array.isArray(hydratedBrandConfig.ExternallyConnectableMatches)
  ? hydratedBrandConfig.ExternallyConnectableMatches
  : ${JSON.stringify(profile.ExternallyConnectableMatches)};
const PORTAL_HANDOFF_COMMANDS = new Set([
  'MJ_EXT_PING',
  'MJ_EXT_SESSION_HANDOFF',
  'MJ_EXT_START_SHARED_DAEMON',
  'MJ_EXT_LAUNCH_PLAYBOOK'
]);
const extApi = globalThis.browser ?? globalThis.chrome;
let lastActiveWebTabId = null;

${this.buildExternallyConnectableMatcherSource()}

function getExtensionRuntimeIdentity() {
  const runtimeId = extApi && extApi.runtime && typeof extApi.runtime.id === 'string' && extApi.runtime.id.length > 0
    ? extApi.runtime.id
    : null;
  const extBaseUrl = extApi && extApi.runtime && typeof extApi.runtime.getURL === 'function'
    ? extApi.runtime.getURL('')
    : (runtimeId ? 'chrome-extension://' + runtimeId + '/' : '');
  return { runtimeId, extBaseUrl };
}

function isAuthorizedExtensionInternalSender(sender) {
  const { runtimeId, extBaseUrl } = getExtensionRuntimeIdentity();
  if (!runtimeId || !sender || typeof sender !== 'object') return false;
  if (sender.id !== runtimeId) return false;
  if (sender.tab) return false;
  if (sender.url && (!extBaseUrl || !String(sender.url).startsWith(extBaseUrl))) return false;
  return true;
}

function isAuthorizedPortalRuntimeSender(sender) {
  if (isAuthorizedExtensionInternalSender(sender)) return true;
  const { runtimeId } = getExtensionRuntimeIdentity();
  if (!runtimeId || !sender || typeof sender !== 'object') return false;
  if (sender.id !== runtimeId) return false;
  const senderUrl = sender.url || (sender.tab && sender.tab.url) || '';
  return matchesExternallyConnectable(senderUrl, EXTERNALLY_CONNECTABLE_MATCHES);
}

function isAuthorizedExternalSender(sender) {
  const senderUrl = (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
  return matchesExternallyConnectable(senderUrl, EXTERNALLY_CONNECTABLE_MATCHES);
}

function isWebTargetTab(tab) {
  if (!tab || !tab.id || !tab.url) return false;
  if (!tab.url.startsWith('http://') && !tab.url.startsWith('https://')) return false;
  return true;
}

function isAllowedNavigationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

async function ensureOffscreenAudioDocument() {
  if (!extApi || !extApi.offscreen || typeof extApi.offscreen.createDocument !== 'function') {
    return false;
  }
  try {
    const alreadyExists = typeof extApi.offscreen.hasDocument === 'function'
      ? await extApi.offscreen.hasDocument()
      : false;
    if (!alreadyExists) {
      await extApi.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK', 'USER_MEDIA'],
        justification: 'Maintain 0ms zero-blip extension voice session across tab navigations.'
      });
    }
    return true;
  } catch {
    return false;
  }
}

async function openSidePanelIfAvailable(sender) {
  try {
    const windowId = sender && sender.tab && typeof sender.tab.windowId === 'number'
      ? sender.tab.windowId
      : undefined;
    if (extApi && extApi.sidePanel && typeof extApi.sidePanel.open === 'function') {
      if (windowId !== undefined) {
        await extApi.sidePanel.open({ windowId });
        return true;
      }
      if (extApi.tabs && typeof extApi.tabs.query === 'function') {
        const activeTabs = await extApi.tabs.query({ active: true, lastFocusedWindow: true });
        const targetWinId = activeTabs && activeTabs[0] && typeof activeTabs[0].windowId === 'number'
          ? activeTabs[0].windowId
          : undefined;
        if (targetWinId !== undefined) {
          await extApi.sidePanel.open({ windowId: targetWinId });
          return true;
        }
      }
    } else if (extApi && extApi.sidebarAction && typeof extApi.sidebarAction.open === 'function') {
      await extApi.sidebarAction.open();
      return true;
    }
  } catch {
    // Side panel open may require a user gesture or be unavailable in headless tests
  }
  return false;
}

if (extApi && extApi.sidePanel && extApi.sidePanel.setPanelBehavior) {
  extApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else if (extApi && extApi.sidebarAction && extApi.sidebarAction.setPanel) {
  extApi.sidebarAction.setPanel({ panel: 'sidepanel.html' }).catch(() => {});
}

// Automatically inject content-script.js into already-open http/https tabs when the extension is loaded or reloaded
async function injectIntoExistingTabs() {
  if (!extApi || !extApi.tabs || !extApi.scripting) return;
  try {
    const tabs = await extApi.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (tab.id) {
        extApi.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content-script.js']
        }).catch(() => {});
      }
    }
  } catch {}
}

if (extApi && extApi.runtime && extApi.runtime.onInstalled) {
  extApi.runtime.onInstalled.addListener(() => {
    injectIntoExistingTabs();
  });
}

async function resolveActiveWebTab() {
  if (!extApi || !extApi.tabs) return null;
  const activeTabs = await extApi.tabs.query({ active: true, currentWindow: true });
  let targetTab = activeTabs.find(isWebTargetTab) || null;
  if (!targetTab && lastActiveWebTabId) {
    try {
      const candidate = await extApi.tabs.get(lastActiveWebTabId);
      if (isWebTargetTab(candidate)) targetTab = candidate;
    } catch {}
  }
  if (!targetTab) {
    const allTabs = await extApi.tabs.query({ currentWindow: true });
    targetTab = allTabs.find(isWebTargetTab) || null;
  }
  return targetTab;
}

function toOriginPermissionPattern(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
      return parsed.origin + '/*';
    }
  } catch {}
  return null;
}

async function isMissingHostPermissionError(err, requiredOrigin) {
  if (requiredOrigin && extApi && extApi.permissions && typeof extApi.permissions.contains === 'function') {
    try {
      const hasAccess = await extApi.permissions.contains({ origins: [requiredOrigin] });
      if (!hasAccess) return true;
    } catch {}
  }
  const msg = String((err && err.message) || err || '').toLowerCase();
  return (
    msg.includes('cannot access contents of') ||
    msg.includes('must request permission to access') ||
    msg.includes('missing host permission') ||
    msg.includes('host permission')
  );
}

async function forwardCommandToActiveWebTab(commandType, commandPayload) {
  if (!extApi || !extApi.tabs) {
    return { Success: false, ErrorMessage: 'Tabs API unavailable' };
  }
  try {
    const targetTab = await resolveActiveWebTab();
    if (!targetTab || !targetTab.id) {
      return { Success: false, ErrorMessage: 'No active web tab found' };
    }
    try {
      return await extApi.tabs.sendMessage(
        targetTab.id,
        { Type: commandType, Payload: commandPayload || {} },
        { frameId: 0 }
      );
    } catch {
      if (extApi.scripting) {
        try {
          await extApi.scripting.executeScript({
            target: { tabId: targetTab.id },
            files: ['content-script.js']
          });
        } catch (injectErr) {
          const requiredOrigin = toOriginPermissionPattern(targetTab.url);
          if (requiredOrigin && (await isMissingHostPermissionError(injectErr, requiredOrigin))) {
            return {
              Success: false,
              ErrorCode: 'host_permission_required',
              RequiredOrigin: requiredOrigin,
              ErrorMessage: 'Host permission required for ' + requiredOrigin + '. Grant site access in the Side Panel to continue.'
            };
          }
          throw injectErr;
        }
        return await extApi.tabs.sendMessage(
          targetTab.id,
          { Type: commandType, Payload: commandPayload || {} },
          { frameId: 0 }
        );
      }
    }
  } catch (err) {
    return { Success: false, ErrorMessage: err && err.message ? err.message : String(err) };
  }
  return { Success: false, ErrorMessage: 'Failed to reach content script' };
}

function extractVerifiedSenderOrigin(sender) {
  const rawUrl = (sender && (sender.url || (sender.tab && sender.tab.url))) || '';
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeHandoffPayload(payload, sender) {
  const defaultPrivacyMode = hydratedBrandConfig.RunPrivacyMode || 'EphemeralPayload';
  const resolvedPrivacyMode =
    payload && (payload.RunPrivacyMode === 'Standard' || payload.RunPrivacyMode === 'EphemeralPayload')
      ? payload.RunPrivacyMode
      : defaultPrivacyMode;
  const normalized = Object.assign({}, payload || {}, { RunPrivacyMode: resolvedPrivacyMode });
  const verifiedOrigin = extractVerifiedSenderOrigin(sender);
  if (verifiedOrigin) {
    normalized.Origin = verifiedOrigin;
    normalized.HostOrigin = verifiedOrigin;
  }
  return normalized;
}

function notifyPanelHandoffCommitted(normalizedPayload) {
  if (extApi && extApi.runtime && typeof extApi.runtime.sendMessage === 'function') {
    Promise.resolve(
      extApi.runtime.sendMessage({
        Type: 'MJ_EXT_HANDOFF_COMMITTED',
        Payload: normalizedPayload
      })
    ).catch(() => {});
  }
}

let handoffArrivalSeq = 0;
let handoffSignOutArrivalSeq = 0;
let durableGenerationBase = 0;
let workerInitResolved = false;
let workerInitPromise = null;
let lastWorkerInitError = null;
let handoffWriteQueue = Promise.resolve();
let activeHandoffCommits = 0;
let lastCommittedHandoff = null;
let dirtyStorageSeq = 0;
let dirtyStorageGeneration = 0;
let isInternalRollbackRemove = false;
const pendingInternalRollbackGenerations = new Set();

function invalidateWorkerHandoffState() {
  handoffArrivalSeq += 1;
  handoffSignOutArrivalSeq = handoffArrivalSeq;
  lastCommittedHandoff = null;
}

function applyRecoveredHandoffInit(result) {
  if (!result || !result.ok) {
    lastWorkerInitError =
      (result && result.error) ||
      new Error('Failed to recover durable handoff generation from local storage.');
    workerInitResolved = false;
    return;
  }
  lastWorkerInitError = null;
  const items = result.items;
  if (items && typeof items === 'object') {
    const rawStoredGen = Number(items.mj_ext_handoff_generation);
    const storedGen = Number.isFinite(rawStoredGen) && rawStoredGen >= 0 ? rawStoredGen : 0;
    const rawSessionGen =
      items.mj_ext_handoff_session && typeof items.mj_ext_handoff_session.HandoffGeneration === 'number'
        ? items.mj_ext_handoff_session.HandoffGeneration
        : 0;
    const sessionGen = Number.isFinite(rawSessionGen) && rawSessionGen >= 0 ? rawSessionGen : 0;
    const recoveredGen = Math.max(storedGen, sessionGen);
    if (Number.isFinite(recoveredGen) && recoveredGen > durableGenerationBase) {
      durableGenerationBase = recoveredGen;
    }
    if (
      handoffSignOutArrivalSeq === 0 &&
      items.mj_ext_handoff_session &&
      typeof items.mj_ext_handoff_session === 'object' &&
      items.mj_ext_handoff_session.Committed !== false
    ) {
      lastCommittedHandoff = items.mj_ext_handoff_session;
    }
  }
  workerInitResolved = true;
}

function toStorageReadError(err) {
  if (err instanceof Error) {
    return err;
  }
  if (err && typeof err === 'object' && typeof err.message === 'string') {
    return new Error(err.message);
  }
  return new Error(String(err || 'Storage read failed'));
}

function readLocalStorageKeysSyncOrAsync(keys, onResult) {
  if (!extApi || !extApi.storage || !extApi.storage.local || typeof extApi.storage.local.get !== 'function') {
    const res = { ok: true, items: null, noStorage: true };
    onResult(res);
    return null;
  }
  const getFn = extApi.storage.local.get;
  if (getFn.length >= 2) {
    let syncDone = false;
    let asyncResolve = null;
    const promise = new Promise((resolve) => {
      asyncResolve = resolve;
    });
    try {
      getFn.call(extApi.storage.local, keys, (items) => {
        syncDone = true;
        const lastErr = extApi.runtime && extApi.runtime.lastError;
        const res = lastErr
          ? { ok: false, error: toStorageReadError(lastErr) }
          : { ok: true, items: items || {} };
        onResult(res);
        if (asyncResolve) asyncResolve(res);
      });
    } catch (err) {
      syncDone = true;
      const res = { ok: false, error: toStorageReadError(err) };
      onResult(res);
      if (asyncResolve) asyncResolve(res);
    }
    return syncDone ? null : promise;
  }
  try {
    return Promise.resolve(getFn.call(extApi.storage.local, keys))
      .then((items) => {
        const res = { ok: true, items: items || {} };
        onResult(res);
        return res;
      })
      .catch((err) => {
        const res = { ok: false, error: toStorageReadError(err) };
        onResult(res);
        return res;
      });
  } catch (err) {
    const res = { ok: false, error: toStorageReadError(err) };
    onResult(res);
    return null;
  }
}

async function readLocalStorageKeys(keys) {
  if (!extApi || !extApi.storage || !extApi.storage.local || typeof extApi.storage.local.get !== 'function') {
    return { ok: true, items: null, noStorage: true };
  }
  const getFn = extApi.storage.local.get;
  if (getFn.length >= 2) {
    return await new Promise((resolve) => {
      try {
        getFn.call(extApi.storage.local, keys, (items) => {
          const lastErr = extApi.runtime && extApi.runtime.lastError;
          if (lastErr) {
            resolve({ ok: false, error: toStorageReadError(lastErr) });
            return;
          }
          resolve({ ok: true, items: items || {} });
        });
      } catch (err) {
        resolve({ ok: false, error: toStorageReadError(err) });
      }
    });
  }
  try {
    const items = await Promise.resolve(getFn.call(extApi.storage.local, keys));
    return { ok: true, items: items || {} };
  } catch (err) {
    return { ok: false, error: toStorageReadError(err) };
  }
}

function ensureWorkerHandoffInitialized() {
  if (workerInitResolved) {
    return null;
  }
  if (!workerInitPromise) {
    const initCall = readLocalStorageKeysSyncOrAsync(
      ['mj_ext_handoff_generation', 'mj_ext_handoff_session'],
      applyRecoveredHandoffInit
    );
    if (initCall) {
      const wrapped = initCall.then((res) => {
        if (!workerInitResolved && workerInitPromise === wrapped) {
          workerInitPromise = null;
        }
        return res;
      });
      workerInitPromise = wrapped;
    }
  }
  return workerInitPromise;
}

ensureWorkerHandoffInitialized();

if (
  extApi &&
  extApi.storage &&
  extApi.storage.onChanged &&
  typeof extApi.storage.onChanged.addListener === 'function'
) {
  extApi.storage.onChanged.addListener((changes, areaName) => {
    if (
      areaName === 'local' &&
      changes &&
      Object.prototype.hasOwnProperty.call(changes, 'mj_ext_handoff_session')
    ) {
      const change = changes.mj_ext_handoff_session;
      if (!change || change.newValue === undefined || change.newValue === null) {
        const rawOldGen =
          change && change.oldValue && typeof change.oldValue.HandoffGeneration === 'number'
            ? change.oldValue.HandoffGeneration
            : null;
        const oldGen =
          rawOldGen !== null && Number.isFinite(rawOldGen) && rawOldGen >= 0 ? rawOldGen : null;
        const authChange = changes.mj_ext_auth_session;
        const authRemoved =
          Boolean(authChange) &&
          (authChange.newValue === undefined || authChange.newValue === null) &&
          authChange.oldValue !== undefined;
        if (
          !authRemoved &&
          (isInternalRollbackRemove ||
            (oldGen !== null && pendingInternalRollbackGenerations.has(oldGen)))
        ) {
          if (oldGen !== null) {
            pendingInternalRollbackGenerations.delete(oldGen);
          }
          return;
        }
        // Generation check: stale removal events (oldGen < currentGen) must NEVER wipe a newer
        // in-flight or committed handoff.
        const currentGen = durableGenerationBase + handoffArrivalSeq;
        if (!authRemoved && oldGen !== null && currentGen > 0 && oldGen < currentGen) {
          return;
        }
        invalidateWorkerHandoffState();
      }
    }
  });
}

async function clearStagedHandoff() {
  if (extApi && extApi.storage && extApi.storage.local && typeof extApi.storage.local.remove === 'function') {
    await Promise.resolve(extApi.storage.local.remove('mj_ext_handoff_staging')).catch(() => {});
  }
}

async function rollbackSupersededStorage(failedArrivalSeq) {
  await clearStagedHandoff();
  if (dirtyStorageSeq <= 0 || failedArrivalSeq !== handoffArrivalSeq) {
    return;
  }
  if (!extApi || !extApi.storage || !extApi.storage.local) {
    return;
  }
  try {
    if (handoffSignOutArrivalSeq > dirtyStorageSeq) {
      if (typeof extApi.storage.local.remove === 'function') {
        await Promise.resolve(
          extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
        ).catch(() => {});
      }
      dirtyStorageSeq = 0;
      dirtyStorageGeneration = 0;
      return;
    }
    if (lastCommittedHandoff === null) {
      if (dirtyStorageGeneration > 0) {
        pendingInternalRollbackGenerations.add(dirtyStorageGeneration);
        if (extApi.runtime && typeof extApi.runtime.sendMessage === 'function') {
          Promise.resolve(
            extApi.runtime.sendMessage({
              Type: 'MJ_EXT_HANDOFF_ROLLED_BACK',
              Payload: { HandoffGeneration: dirtyStorageGeneration }
            })
          ).catch(() => {});
        }
      }
      if (typeof extApi.storage.local.remove === 'function') {
        isInternalRollbackRemove = true;
        try {
          await Promise.resolve(extApi.storage.local.remove('mj_ext_handoff_session')).catch(() => {});
        } finally {
          isInternalRollbackRemove = false;
        }
      }
      dirtyStorageSeq = 0;
      dirtyStorageGeneration = 0;
      return;
    }
    if (typeof extApi.storage.local.set === 'function') {
      const rollbackSignOutSeq = handoffSignOutArrivalSeq;
      await extApi.storage.local.set({
        mj_ext_handoff_session: lastCommittedHandoff,
        mj_ext_handoff_generation: durableGenerationBase + handoffArrivalSeq
      });
      if (handoffSignOutArrivalSeq > rollbackSignOutSeq && typeof extApi.storage.local.remove === 'function') {
        await Promise.resolve(
          extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
        ).catch(() => {});
      }
    }
    dirtyStorageSeq = 0;
    dirtyStorageGeneration = 0;
  } catch {}
}

function commitOrderedHandoff(normalizedPayload, options) {
  const requireLocalStorage = Boolean(options && options.requireLocalStorage);
  const arrivalSeq = ++handoffArrivalSeq;
  const runCommit = async () => {
    const initPromise = ensureWorkerHandoffInitialized();
    const initResult = initPromise ? await initPromise : null;
    if (!workerInitResolved) {
      throw (
        (initResult && initResult.error) ||
        lastWorkerInitError ||
        new Error('Failed to recover durable handoff generation from local storage.')
      );
    }
    if (arrivalSeq !== handoffArrivalSeq) {
      if (
        handoffSignOutArrivalSeq > arrivalSeq &&
        dirtyStorageSeq > 0 &&
        extApi &&
        extApi.storage &&
        extApi.storage.local &&
        typeof extApi.storage.local.remove === 'function'
      ) {
        await Promise.resolve(
          extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
        ).catch(() => {});
        dirtyStorageSeq = 0;
        dirtyStorageGeneration = 0;
      }
      return { Superseded: true };
    }
    const orderGeneration = durableGenerationBase + arrivalSeq;
    const stagedPayload = Object.assign({}, normalizedPayload, {
      HandoffGeneration: orderGeneration,
      AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
      Committed: false
    });
    const committedPayload = Object.assign({}, stagedPayload, {
      Committed: true
    });
    if (extApi && extApi.storage && extApi.storage.local && typeof extApi.storage.local.set === 'function') {
      if (dirtyStorageSeq === 0 && lastCommittedHandoff !== null && typeof extApi.storage.local.get === 'function') {
        const currentStoredRes = await readLocalStorageKeys(['mj_ext_handoff_session']);
        if (!currentStoredRes.ok) {
          throw currentStoredRes.error || new Error('Failed to verify current handoff state in local storage.');
        }
        const currentStored = currentStoredRes.items;
        if (currentStored && typeof currentStored === 'object' && !currentStored.mj_ext_handoff_session) {
          lastCommittedHandoff = null;
        }
        if (arrivalSeq !== handoffArrivalSeq) {
          return { Superseded: true };
        }
      }
      // Phase 1: Stage uncommitted handoff outside authoritative mj_ext_handoff_session
      // so a bootstrapping Side Panel never adopts an uncommitted or superseded handoff.
      try {
        await extApi.storage.local.set({
          mj_ext_handoff_staging: stagedPayload,
          mj_ext_handoff_generation: orderGeneration
        });
      } catch (stageErr) {
        if (handoffSignOutArrivalSeq > arrivalSeq && dirtyStorageSeq > 0 && typeof extApi.storage.local.remove === 'function') {
          await Promise.resolve(
            extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
          ).catch(() => {});
          dirtyStorageSeq = 0;
          dirtyStorageGeneration = 0;
        } else {
          await rollbackSupersededStorage(arrivalSeq);
        }
        throw stageErr;
      }
      if (arrivalSeq !== handoffArrivalSeq) {
        await clearStagedHandoff();
        if (handoffSignOutArrivalSeq > arrivalSeq && typeof extApi.storage.local.remove === 'function') {
          await Promise.resolve(
            extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
          ).catch(() => {});
          dirtyStorageSeq = 0;
          dirtyStorageGeneration = 0;
        }
        return { Superseded: true };
      }
      // Phase 2: Promote staged handoff atomically into authoritative mj_ext_handoff_session
      try {
        await extApi.storage.local.set({
          mj_ext_handoff_session: committedPayload,
          mj_ext_handoff_generation: orderGeneration
        });
      } catch (writeErr) {
        if (handoffSignOutArrivalSeq > arrivalSeq && dirtyStorageSeq > 0 && typeof extApi.storage.local.remove === 'function') {
          await Promise.resolve(
            extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
          ).catch(() => {});
          dirtyStorageSeq = 0;
          dirtyStorageGeneration = 0;
        } else {
          await rollbackSupersededStorage(arrivalSeq);
        }
        throw writeErr;
      }
      await clearStagedHandoff();
      if (arrivalSeq !== handoffArrivalSeq) {
        if (handoffSignOutArrivalSeq > arrivalSeq && typeof extApi.storage.local.remove === 'function') {
          await Promise.resolve(
            extApi.storage.local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session', 'mj_ext_handoff_staging'])
          ).catch(() => {});
          dirtyStorageSeq = 0;
          dirtyStorageGeneration = 0;
        } else {
          dirtyStorageSeq = arrivalSeq;
          dirtyStorageGeneration = orderGeneration;
        }
        return { Superseded: true };
      }
      dirtyStorageSeq = 0;
      dirtyStorageGeneration = 0;
      lastCommittedHandoff = committedPayload;
      notifyPanelHandoffCommitted(committedPayload);
      return { Superseded: false };
    }
    if (requireLocalStorage) {
      throw new Error('Extension local storage is unavailable.');
    }
    if (extApi && extApi.runtime && typeof extApi.runtime.sendMessage === 'function') {
      if (arrivalSeq === handoffArrivalSeq) {
        await extApi.runtime.sendMessage({ Type: 'MJ_EXT_HOST_SYNC', Payload: committedPayload });
        if (arrivalSeq === handoffArrivalSeq) {
          lastCommittedHandoff = committedPayload;
        }
      }
      return { Superseded: arrivalSeq !== handoffArrivalSeq };
    }
    throw new Error('Extension handoff storage and runtime delivery are unavailable.');
  };
  const runTrackedCommit = async () => {
    activeHandoffCommits += 1;
    try {
      return await runCommit();
    } finally {
      activeHandoffCommits -= 1;
    }
  };
  const nextCommit =
    activeHandoffCommits === 0
      ? runTrackedCommit()
      : handoffWriteQueue.then(runTrackedCommit, runTrackedCommit);
  handoffWriteQueue = nextCommit.catch(() => {});
  return nextCommit;
}

async function handlePortalHandoffMessage(msg, sender) {
  if (msg.Type === 'MJ_EXT_PING') {
    return {
      Installed: true,
      Version: EXTENSION_VERSION,
      BrandSlug: BRAND_SLUG,
      ActiveTopology: 'topology-a-shared-daemon'
    };
  }
  if (!msg.Payload || typeof msg.Payload !== 'object') {
    return {
      Accepted: false,
      ActiveTopology: 'topology-a-shared-daemon',
      ZeroBlipGuaranteed: false,
      ExtensionVersion: EXTENSION_VERSION,
      BrandSlug: BRAND_SLUG,
      ErrorMessage: 'Missing ExtensionSessionHandoffPayload in external message.'
    };
  }
  const normalizedPayload = normalizeHandoffPayload(msg.Payload, sender);
  if (msg.Type === 'MJ_EXT_START_SHARED_DAEMON') {
    normalizedPayload.Topology = 'topology-a-shared-daemon';
  }
  const activeTopology = normalizedPayload.Topology || 'topology-a-shared-daemon';
  const zeroBlipGuaranteed = activeTopology === 'topology-a-shared-daemon';

  try {
    // Synchronously claim arrivalSeq via commitOrderedHandoff BEFORE any async side effects
    // so concurrent external handoffs and internal MJ_EXT_HOST_SYNC updates preserve strict arrival order.
    const outcome = await commitOrderedHandoff(normalizedPayload, { requireLocalStorage: false });
    if (outcome && outcome.Superseded) {
      return {
        Accepted: false,
        ActiveTopology: activeTopology,
        ZeroBlipGuaranteed: false,
        ExtensionVersion: EXTENSION_VERSION,
        BrandSlug: BRAND_SLUG,
        RunPrivacyMode: normalizedPayload.RunPrivacyMode,
        ErrorMessage: 'Session handoff superseded by a newer request.'
      };
    }
    if (msg.Type === 'MJ_EXT_START_SHARED_DAEMON' || activeTopology === 'topology-a-shared-daemon') {
      await ensureOffscreenAudioDocument();
    }
    if (
      msg.Type === 'MJ_EXT_SESSION_HANDOFF' ||
      msg.Type === 'MJ_EXT_START_SHARED_DAEMON' ||
      msg.Type === 'MJ_EXT_LAUNCH_PLAYBOOK'
    ) {
      await openSidePanelIfAvailable(sender);
    }
    return {
      Accepted: true,
      ActiveTopology: activeTopology,
      ZeroBlipGuaranteed: zeroBlipGuaranteed,
      ExtensionVersion: EXTENSION_VERSION,
      BrandSlug: BRAND_SLUG,
      RunPrivacyMode: normalizedPayload.RunPrivacyMode
    };
  } catch (err) {
    return {
      Accepted: false,
      ActiveTopology: activeTopology,
      ZeroBlipGuaranteed: false,
      ExtensionVersion: EXTENSION_VERSION,
      BrandSlug: BRAND_SLUG,
      RunPrivacyMode: normalizedPayload.RunPrivacyMode,
      ErrorMessage: err && err.message ? String(err.message) : String(err)
    };
  }
}

const attachedCdpTabs = new Set();
const cdpLifecycleChain = new Map();

function enqueueCdpTabTransition(tabId, work) {
  const prev = cdpLifecycleChain.get(tabId) || Promise.resolve();
  const next = prev.catch(() => undefined).then(work);
  const settled = next.finally(() => {
    if (cdpLifecycleChain.get(tabId) === settled) {
      cdpLifecycleChain.delete(tabId);
    }
  });
  cdpLifecycleChain.set(tabId, settled);
  return next;
}

if (extApi && extApi.debugger && extApi.debugger.onDetach && typeof extApi.debugger.onDetach.addListener === 'function') {
  extApi.debugger.onDetach.addListener((source) => {
    if (source && typeof source.tabId === 'number') {
      attachedCdpTabs.delete(source.tabId);
    }
  });
}

async function handleCdpAttach(tabId) {
  if (typeof tabId !== 'number') {
    return { Success: false, ErrorCode: 'invalid_tab_id', ErrorMessage: 'Valid TabId is required for CDP attach.' };
  }
  if (!extApi || !extApi.debugger || typeof extApi.debugger.attach !== 'function') {
    return { Success: false, ErrorCode: 'debugger_unavailable', ErrorMessage: 'chrome.debugger API is unavailable.' };
  }
  return enqueueCdpTabTransition(tabId, async () => {
    if (attachedCdpTabs.has(tabId)) {
      return { Success: true, Attached: true };
    }
    try {
      if (extApi.permissions && typeof extApi.permissions.contains === 'function') {
        const hasPerm = await extApi.permissions.contains({ permissions: ['debugger'] });
        if (!hasPerm && typeof extApi.permissions.request === 'function') {
          // raw-pool-ok: Chrome MV3 permissions.request() API, not an mssql pool
          const granted = await extApi.permissions.request({ permissions: ['debugger'] });
          if (!granted) {
            return { Success: false, ErrorCode: 'debugger_permission_denied', ErrorMessage: 'Debugger permission denied.' };
          }
        }
      }
      await extApi.debugger.attach({ tabId }, '1.3');
      attachedCdpTabs.add(tabId);
      return { Success: true, Attached: true };
    } catch (err) {
      return { Success: false, ErrorCode: 'cdp_attach_failed', ErrorMessage: err && err.message ? String(err.message) : String(err) };
    }
  });
}

async function handleCdpDetach(tabId) {
  if (typeof tabId !== 'number') {
    return { Success: false, ErrorCode: 'invalid_tab_id', ErrorMessage: 'Valid TabId is required for CDP detach.' };
  }
  return enqueueCdpTabTransition(tabId, async () => {
    if (!attachedCdpTabs.has(tabId)) {
      return { Success: true, Detached: true };
    }
    try {
      if (extApi && extApi.debugger && typeof extApi.debugger.detach === 'function') {
        await extApi.debugger.detach({ tabId });
      }
    } catch {}
    attachedCdpTabs.delete(tabId);
    return { Success: true, Detached: true };
  });
}

async function handleCdpSendCommand(tabId, method, params) {
  if (typeof tabId !== 'number' || !method) {
    return { Success: false, ErrorCode: 'invalid_cdp_command', ErrorMessage: 'TabId and Method are required.' };
  }
  if (!extApi || !extApi.debugger || typeof extApi.debugger.sendCommand !== 'function') {
    return { Success: false, ErrorCode: 'debugger_unavailable', ErrorMessage: 'chrome.debugger.sendCommand is unavailable.' };
  }
  try {
    const result = await extApi.debugger.sendCommand({ tabId }, method, params);
    return { Success: true, Result: result || {} };
  } catch (err) {
    return { Success: false, ErrorCode: 'cdp_command_failed', ErrorMessage: err && err.message ? String(err.message) : String(err) };
  }
}

if (extApi && extApi.runtime && extApi.runtime.onMessage) {
  extApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const msgType = msg && typeof msg.Type === 'string' ? msg.Type : '';
    if (!msgType) {
      return false;
    }

    // 1. Portal handoff commands (MJ_EXT_PING, MJ_EXT_SESSION_HANDOFF, MJ_EXT_START_SHARED_DAEMON,
    //    MJ_EXT_LAUNCH_PLAYBOOK) and authorized portal MJ_EXT_HOST_SYNC
    if (PORTAL_HANDOFF_COMMANDS.has(msgType) || msgType === 'MJ_EXT_HOST_SYNC') {
      if (!isAuthorizedPortalRuntimeSender(sender)) {
        if (typeof sendResponse === 'function') {
          sendResponse({ Success: false, Accepted: false, Error: 'unauthorized_sender' });
        }
        return false;
      }
      if (msgType === 'MJ_EXT_HOST_SYNC') {
        if (!msg.Payload || typeof msg.Payload !== 'object') {
          if (typeof sendResponse === 'function') {
            sendResponse({ Accepted: false, ErrorMessage: 'Missing host sync payload.' });
          }
          return false;
        }
        const normalized = normalizeHandoffPayload(msg.Payload, sender);
        commitOrderedHandoff(normalized, { requireLocalStorage: true })
          .then((outcome) => {
            if (typeof sendResponse === 'function') {
              if (outcome && outcome.Superseded) {
                sendResponse({
                  Accepted: false,
                  Superseded: true,
                  RunPrivacyMode: normalized.RunPrivacyMode,
                  ErrorMessage: 'Session handoff superseded by a newer request.'
                });
              } else {
                sendResponse({ Accepted: true, RunPrivacyMode: normalized.RunPrivacyMode });
              }
            }
          })
          .catch((err) => {
            if (typeof sendResponse === 'function') {
              sendResponse({
                Accepted: false,
                ErrorMessage: err && err.message ? String(err.message) : String(err)
              });
            }
          });
        return true;
      }
      handlePortalHandoffMessage(msg, sender).then((res) => {
        if (typeof sendResponse === 'function') {
          sendResponse(res);
        }
      });
      return true;
    }

    // 2. Privileged extension-internal commands: STRICTLY require non-tab extension origin
    if (
      msgType === 'MJ_EXT_FORWARD_TO_ACTIVE_TAB' ||
      msgType === 'MJ_EXT_GET_ACTIVE_TAB' ||
      msgType === 'MJ_EXT_NAVIGATE_ACTIVE_TAB' ||
      msgType === 'MJ_EXT_GET_HANDOFF_SESSION' ||
      msgType === 'MJ_EXT_SIGN_OUT' ||
      msgType.startsWith('MJ_EXT_CDP_')
    ) {
      if (!isAuthorizedExtensionInternalSender(sender)) {
        if (typeof sendResponse === 'function') {
          sendResponse({ Success: false, Error: 'unauthorized_sender' });
        }
        return false;
      }
      if (msgType === 'MJ_EXT_SIGN_OUT') {
        invalidateWorkerHandoffState();
        clearStagedHandoff().catch(() => {});
        if (typeof sendResponse === 'function') {
          sendResponse({ SignedOut: true });
        }
        return false;
      }
      if (msgType === 'MJ_EXT_FORWARD_TO_ACTIVE_TAB' && msg.Payload) {
        forwardCommandToActiveWebTab(msg.Payload.CommandType, msg.Payload.CommandPayload).then((res) => {
          sendResponse(res);
        });
        return true;
      }
      if (msgType === 'MJ_EXT_GET_ACTIVE_TAB') {
        resolveActiveWebTab().then((tab) => {
          sendResponse(tab ? { Success: true, Tab: { Id: tab.id, Url: tab.url, Title: tab.title || '' } } : { Success: false, Error: 'no_active_web_tab' });
        });
        return true;
      }
      if (msgType === 'MJ_EXT_NAVIGATE_ACTIVE_TAB') {
        const targetUrl = msg.Payload && typeof msg.Payload.Url === 'string' ? msg.Payload.Url : '';
        if (!isAllowedNavigationUrl(targetUrl)) {
          sendResponse({ Success: false, Error: 'unsafe_url_scheme' });
          return false;
        }
        resolveActiveWebTab().then(async (tab) => {
          if (!tab || !tab.id || !extApi || !extApi.tabs || typeof extApi.tabs.update !== 'function') {
            sendResponse({ Success: false, Error: 'no_active_web_tab' });
            return;
          }
          try {
            await extApi.tabs.update(tab.id, { url: targetUrl });
            sendResponse({ Success: true, Url: targetUrl });
          } catch (err) {
            sendResponse({ Success: false, ErrorMessage: err && err.message ? String(err.message) : String(err) });
          }
        });
        return true;
      }
      if (msgType === 'MJ_EXT_GET_HANDOFF_SESSION') {
        readLocalStorageKeys(['mj_ext_handoff_session']).then((res) => {
          const sess = res.ok && res.items && res.items.mj_ext_handoff_session && res.items.mj_ext_handoff_session.Committed !== false
            ? res.items.mj_ext_handoff_session
            : null;
          sendResponse({ Success: true, HandoffSession: sess });
        });
        return true;
      }
      if (msgType === 'MJ_EXT_CDP_ATTACH') {
        const tabId = msg.Payload && typeof msg.Payload.TabId === 'number' ? msg.Payload.TabId : null;
        handleCdpAttach(tabId).then((res) => sendResponse(res));
        return true;
      }
      if (msgType === 'MJ_EXT_CDP_DETACH') {
        const tabId = msg.Payload && typeof msg.Payload.TabId === 'number' ? msg.Payload.TabId : null;
        handleCdpDetach(tabId).then((res) => sendResponse(res));
        return true;
      }
      if (msgType === 'MJ_EXT_CDP_SEND_COMMAND') {
        const tabId = msg.Payload && typeof msg.Payload.TabId === 'number' ? msg.Payload.TabId : null;
        const method = msg.Payload && typeof msg.Payload.Method === 'string' ? msg.Payload.Method : '';
        const params = msg.Payload && msg.Payload.Params && typeof msg.Payload.Params === 'object' ? msg.Payload.Params : undefined;
        handleCdpSendCommand(tabId, method, params).then((res) => sendResponse(res));
        return true;
      }
      sendResponse({ Success: false, Error: 'unsupported_internal_command' });
      return false;
    }

    return false;
  });
}

if (extApi && extApi.tabs) {
  if (extApi.tabs.onActivated && typeof extApi.tabs.onActivated.addListener === 'function') {
    extApi.tabs.onActivated.addListener(async (activeInfo) => {
      try {
        const tab = await extApi.tabs.get(activeInfo.tabId);
        if (isWebTargetTab(tab)) {
          lastActiveWebTabId = tab.id;
        }
      } catch {}
      extApi.runtime.sendMessage({
        Type: 'MJ_EXT_ACTIVE_TAB_UPDATED',
        Reason: 'activated',
        TabId: activeInfo.tabId,
        WindowId: activeInfo.windowId
      }).catch(() => {});
    });
  }
  if (extApi.tabs.onUpdated && typeof extApi.tabs.onUpdated.addListener === 'function') {
    extApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (!tab || tab.active !== true) {
        return;
      }
      if (isWebTargetTab(tab)) {
        lastActiveWebTabId = tabId;
      }
      if (changeInfo.status === 'complete' || changeInfo.status === 'loading' || changeInfo.url) {
        extApi.runtime.sendMessage({
          Type: 'MJ_EXT_ACTIVE_TAB_UPDATED',
          Reason: 'updated',
          Active: true,
          TabId: tabId,
          WindowId: tab.windowId,
          Status: changeInfo.status,
          Url: changeInfo.url || tab.url
        }).catch(() => {});
      }
    });
  }
}

if (extApi && extApi.runtime && extApi.runtime.onMessageExternal) {
  extApi.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
    if (!isAuthorizedExternalSender(sender)) {
      if (typeof sendResponse === 'function') {
        sendResponse({ Success: false, Accepted: false, Error: 'unauthorized_sender' });
      }
      return false;
    }
    const msgType = msg && typeof msg.Type === 'string' ? msg.Type : '';
    if (!PORTAL_HANDOFF_COMMANDS.has(msgType)) {
      if (typeof sendResponse === 'function') {
        sendResponse({ Success: false, Accepted: false, Error: 'unauthorized_command' });
      }
      return false;
    }
    handlePortalHandoffMessage(msg, sender).then((res) => {
      if (typeof sendResponse === 'function') {
        sendResponse(res);
      }
    });
    return true;
  });
}
`;
    }

    /**
     * Resolves the compiled standalone Angular 21 Side Panel output directory
     * (`@memberjunction/browser-extension-host/dist/sidepanel-app/browser`).
     */
    private resolveCompiledSidePanelAppDir(): string {
        const currentDir = path.dirname(fileURLToPath(import.meta.url));
        const candidates: string[] = [];

        try {
            const req = createRequire(import.meta.url);
            const hostPkgJsonPath = req.resolve('@memberjunction/browser-extension-host/package.json');
            candidates.push(path.join(path.dirname(hostPkgJsonPath), 'dist', 'sidepanel-app', 'browser'));
        } catch {
            // Fall through to workspace relative path
        }
        candidates.push(path.resolve(currentDir, '../../Host/dist/sidepanel-app/browser'));

        for (const candidate of candidates) {
            if (fs.existsSync(path.join(candidate, 'main.js'))) {
                return candidate;
            }
        }

        throw new Error(
            `Compiled Angular Side Panel bundle not found in [@memberjunction/browser-extension-host]. ` +
                `Expected main.js in: ${candidates.join(' or ')}. Run "npm run build" in packages/BrowserExtension/Host first.`
        );
    }

    /**
     * Copies the compiled Angular 21 Side Panel assets (`main.js`, `polyfills.js`, `styles.css`,
     * `chunk-*.js`, `media/*`) into `<unpackedDir>/sidepanel-app/`.
     */
    private copyCompiledSidePanelApp(unpackedDir: string): void {
        const srcDir = this.resolveCompiledSidePanelAppDir();
        const destDir = path.join(unpackedDir, 'sidepanel-app');
        if (fs.existsSync(destDir)) {
            fs.rmSync(destDir, { recursive: true, force: true });
        }
        fs.mkdirSync(destDir, { recursive: true });
        fs.cpSync(srcDir, destDir, {
            recursive: true,
            filter: (srcPath) => path.basename(srcPath) !== 'index.html',
        });
    }

    /**
     * Emits Manifest V3 CSP-compliant `brand-config.js` (zero inline scripts) that
     * provides `globalThis.__MJ_EXTENSION_BRAND_PROFILE__` (`window.__MJ_EXTENSION_BRAND_PROFILE__`)
     * to both the Service Worker (`import './brand-config.js'`) and the Angular 21 Side Panel.
     */
    private generateBrandConfigScript(profile: ExtensionBrandProfile): string {
        return `// Manifest V3 CSP-safe brand configuration
globalThis.__MJ_EXTENSION_BRAND_PROFILE__ = ${JSON.stringify(profile, null, 2)};
`;
    }

    /**
     * Emits Manifest V3 CSP-compliant `sidepanel.html` mounting the standalone Angular 21
     * Side Panel application (`<mj-extension-sidepanel-app>`) directly inside the extension origin
     * with zero inline scripts, zero `<iframe>`, and zero `MJExplorer` (`<mj-shell>`) overhead.
     */
    private generateSidePanelHtml(profile: ExtensionBrandProfile): string {
        const pageTitle = this.escapeHtml(profile.SidePanelHeaderTitle ?? profile.BrandName);
        const safeSlug = this.escapeHtml(profile.BrandSlug);
        return `<!DOCTYPE html>
<html lang="en" data-theme-overlay="${safeSlug}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <title>${pageTitle}</title>
  <base href="./sidepanel-app/" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="../brand-theme.css" />
  <script src="../brand-config.js"></script>
</head>
<body>
  <mj-extension-sidepanel-app></mj-extension-sidepanel-app>
  <script src="polyfills.js" type="module"></script>
  <script src="main.js" type="module"></script>
</body>
</html>
`;
    }

    private generateOffscreenAudioScript(profile: ExtensionBrandProfile): string {
        const safeBrandName = this.sanitizeJsComment(profile.BrandName);
        const safeBrandSlug = this.sanitizeJsComment(profile.BrandSlug);
        return `// Offscreen Audio Daemon for ${safeBrandName} (${safeBrandSlug}) — Topology A 0ms Continuity
window.__MJ_OFFSCREEN_DAEMON_READY__ = true;
`;
    }

    /**
     * Emits Manifest V3 CSP-compliant `mj-audio-worklets.js` bundling the inline AudioWorklet
     * processors used by `@memberjunction/ai-realtime-client` (`mj-realtime-pcm16-capture`) and
     * `@memberjunction/ng-conversations` (`mj-pcm-capture`), allowing `AudioWorklet.addModule()`
     * to run cleanly under `script-src 'self'` inside `chrome-extension://` pages.
     */
    private generateAudioWorkletsScript(): string {
        return `// Manifest V3 AudioWorklet processors
class MJRealtimePcm16Capture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      this.port.postMessage(channel.slice(0));
    }
    return true;
  }
}

class MJPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice(0));
    }
    return true;
  }
}

try {
  registerProcessor('mj-realtime-pcm16-capture', MJRealtimePcm16Capture);
} catch {}

try {
  registerProcessor('mj-pcm-capture', MJPcmCaptureProcessor);
} catch {}
`;
    }

    /**
     * Emits Manifest V3 CSP-compliant `mic-permission.html` popup page so Chrome can anchor
     * the one-time microphone permission bubble for `chrome-extension://<id>` (Chrome Side Panels
     * cannot display initial `getUserMedia` permission bubbles without an extension tab/popup).
     */
    private generateMicPermissionHtml(profile: ExtensionBrandProfile): string {
        const safeSlug = this.escapeHtml(profile.BrandSlug);
        const safeAssistantName = this.escapeHtml(profile.AssistantDisplayName);
        return `<!DOCTYPE html>
<html lang="en" data-theme-overlay="${safeSlug}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <title>Enable Microphone — ${safeAssistantName}</title>
  <link rel="stylesheet" href="brand-theme.css" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: var(--mj-bg-surface-sunken, #f8fafc);
      color: var(--mj-text-primary, #0f172a);
      font-family: var(--mj-font-family, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif);
    }
    .mj-mic-card {
      background: var(--mj-bg-surface, #ffffff);
      border: 1px solid var(--mj-border-default, #e2e8f0);
      border-radius: 14px;
      padding: 22px 20px;
      max-width: 360px;
      width: 100%;
      text-align: center;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
    }
    .mj-mic-badge {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      margin: 0 auto 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--mj-brand-primary, #0076b6) 12%, #ffffff);
      color: var(--mj-brand-primary, #0076b6);
      font-size: 22px;
      font-weight: 700;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 16px;
      font-weight: 700;
    }
    p {
      margin: 0 0 14px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--mj-text-secondary, #475569);
    }
    .mj-mic-status {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-brand-primary, #0076b6);
      margin-bottom: 12px;
    }
    .mj-mic-status.error {
      color: var(--mj-status-error);
    }
    button {
      font-family: inherit;
      font-size: 13px;
      font-weight: 700;
      padding: 9px 16px;
      border-radius: 8px;
      border: 1px solid var(--mj-brand-primary, #0076b6);
      background: var(--mj-brand-primary, #0076b6);
      color: var(--mj-brand-on-primary, #ffffff);
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="mj-mic-card">
    <div class="mj-mic-badge">🎙️</div>
    <h1>Enable Microphone for ${safeAssistantName}</h1>
    <p>Click <strong>Allow</strong> in Chrome's permission prompt above to start live realtime voice in the Side Panel.</p>
    <div id="mj-mic-status" class="mj-mic-status">Requesting microphone access…</div>
    <button id="mj-mic-retry-btn" type="button" hidden>Grant Microphone Access</button>
  </div>
  <script src="mic-permission.js"></script>
</body>
</html>
`;
    }

    /**
     * Emits Manifest V3 CSP-compliant `mic-permission.js` external script for `mic-permission.html`.
     */
    private generateMicPermissionScript(): string {
        return `// One-time Side Panel microphone permission helper
(function () {
  const statusEl = document.getElementById('mj-mic-status');
  const retryBtn = document.getElementById('mj-mic-retry-btn');

  async function requestMic() {
    if (statusEl) {
      statusEl.textContent = 'Click Allow in the browser prompt above…';
      statusEl.classList.remove('error');
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      if (statusEl) {
        statusEl.textContent = 'Microphone enabled! Returning to Side Panel…';
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage({ Type: 'MJ_EXT_MIC_PERMISSION_RESULT', Granted: true }, () => {
          void chrome.runtime.lastError;
          window.close();
        });
      } else {
        window.close();
      }
    } catch (err) {
      const msg = err && err.message ? String(err.message) : 'Microphone permission was not granted.';
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.classList.add('error');
      }
      if (retryBtn) {
        retryBtn.hidden = false;
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage({ Type: 'MJ_EXT_MIC_PERMISSION_RESULT', Granted: false, ErrorMessage: msg }, () => {
          void chrome.runtime.lastError;
        });
      }
    }
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      void requestMic();
    });
  }

  void requestMic();
})();
`;
    }

    /**
     * Create a standard ZIP archive containing all files in `sourceDir` using pure Node.js
     * CRC32 + Deflate (`node:zlib`) so it works across macOS, Linux, and Windows CI without external `zip` binaries.
     */
    private createZipArchiveFromDirectory(sourceDir: string, zipFilePath: string): void {
        const files = this.collectFilesRecursively(sourceDir, sourceDir);
        const localFileParts: Buffer[] = [];
        const centralDirParts: Buffer[] = [];
        let offset = 0;

        for (const relPath of files) {
            const posixName = relPath.split(path.sep).join('/');
            const nameBuf = Buffer.from(posixName, 'utf8');
            const fullPath = path.join(sourceDir, relPath);

            let compressed: Buffer;
            let crc: number;
            let rawLength: number;

            if (posixName.startsWith('sidepanel-app/')) {
                const fd = fs.openSync(fullPath, 'r');
                try {
                    const stat = fs.fstatSync(fd);
                    const cacheKey = `${posixName}:${stat.size}`;
                    const cached = sidePanelZipDeflateCache.get(cacheKey);
                    if (cached) {
                        compressed = cached.compressed;
                        crc = cached.crc;
                        rawLength = cached.rawLength;
                    } else {
                        const rawData = fs.readFileSync(fd);
                        compressed = zlib.deflateRawSync(rawData);
                        crc = this.computeCrc32(rawData);
                        rawLength = rawData.length;
                        sidePanelZipDeflateCache.set(cacheKey, { compressed, crc, rawLength });
                    }
                } finally {
                    fs.closeSync(fd);
                }
            } else {
                const rawData = fs.readFileSync(fullPath);
                compressed = zlib.deflateRawSync(rawData);
                crc = this.computeCrc32(rawData);
                rawLength = rawData.length;
            }

            // Local file header (30 bytes + filename)
            const localHeader = Buffer.alloc(30);
            localHeader.writeUInt32LE(0x04034b50, 0); // signature
            localHeader.writeUInt16LE(20, 4); // version needed
            localHeader.writeUInt16LE(0, 6); // flags
            localHeader.writeUInt16LE(8, 8); // compression method: deflate
            localHeader.writeUInt16LE(0, 10); // mod time
            localHeader.writeUInt16LE(0, 12); // mod date
            localHeader.writeUInt32LE(crc, 14);
            localHeader.writeUInt32LE(compressed.length, 18);
            localHeader.writeUInt32LE(rawLength, 22);
            localHeader.writeUInt16LE(nameBuf.length, 26);
            localHeader.writeUInt16LE(0, 28); // extra length

            localFileParts.push(localHeader, nameBuf, compressed);

            // Central directory header (46 bytes + filename)
            const centralHeader = Buffer.alloc(46);
            centralHeader.writeUInt32LE(0x02014b50, 0); // signature
            centralHeader.writeUInt16LE(20, 4); // version made by
            centralHeader.writeUInt16LE(20, 6); // version needed
            centralHeader.writeUInt16LE(0, 8); // flags
            centralHeader.writeUInt16LE(8, 10); // compression: deflate
            centralHeader.writeUInt16LE(0, 12); // mod time
            centralHeader.writeUInt16LE(0, 14); // mod date
            centralHeader.writeUInt32LE(crc, 16);
            centralHeader.writeUInt32LE(compressed.length, 20);
            centralHeader.writeUInt32LE(rawLength, 24);
            centralHeader.writeUInt16LE(nameBuf.length, 28);
            centralHeader.writeUInt16LE(0, 30); // extra length
            centralHeader.writeUInt16LE(0, 32); // comment length
            centralHeader.writeUInt16LE(0, 34); // disk number
            centralHeader.writeUInt16LE(0, 36); // internal attrs
            centralHeader.writeUInt16LE(0, 38); // external attrs
            centralHeader.writeUInt32LE(offset, 42); // local header offset

            centralDirParts.push(centralHeader, nameBuf);
            offset += localHeader.length + nameBuf.length + compressed.length;
        }

        const centralDirBuffer = Buffer.concat(centralDirParts);
        const endOfCentralDir = Buffer.alloc(22);
        endOfCentralDir.writeUInt32LE(0x06054b50, 0); // EOCD signature
        endOfCentralDir.writeUInt16LE(0, 4); // disk number
        endOfCentralDir.writeUInt16LE(0, 6); // central dir disk
        endOfCentralDir.writeUInt16LE(files.length, 8);
        endOfCentralDir.writeUInt16LE(files.length, 10);
        endOfCentralDir.writeUInt32LE(centralDirBuffer.length, 12);
        endOfCentralDir.writeUInt32LE(offset, 16);
        endOfCentralDir.writeUInt16LE(0, 20); // comment length

        const finalZip = Buffer.concat([...localFileParts, centralDirBuffer, endOfCentralDir]);
        fs.writeFileSync(zipFilePath, finalZip);
    }

    private collectFilesRecursively(dir: string, rootDir: string): string[] {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const results: string[] = [];
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                results.push(...this.collectFilesRecursively(full, rootDir));
            } else if (entry.isFile()) {
                results.push(path.relative(rootDir, full));
            }
        }
        return results.sort();
    }

    private computeCrc32(buf: Buffer): number {
        let crc = 0xffffffff;
        for (let i = 0; i < buf.length; i++) {
            crc ^= buf[i];
            for (let j = 0; j < 8; j++) {
                crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
            }
        }
        return (crc ^ 0xffffffff) >>> 0;
    }
}
