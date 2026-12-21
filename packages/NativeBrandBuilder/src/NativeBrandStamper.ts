/**
 * @fileoverview White-label native brand stamper producing deterministic assets, theme CSS,
 * `desktop/open-apps-manifest.json`, `desktop/brand-config.json`, and `brand-stamped.json`
 * consumed by `MobileApp/app.config.ts` and `DesktopApp/electron-builder.config.mjs` with
 * zero edits to MJ Core.
 *
 * @module @memberjunction/native-brand-builder
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    Derive,
    EmitLogoOverlayCss,
    EmitOverlayCss,
    ResolveSeeds,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';
import { GenerateNativeBrandAssets } from './AssetGenerator.js';
import {
    BRAND_SLUG_REGEX,
    LoadNativeBrandConfigFromFile,
    NATIVE_BRAND_STAMP_SCHEMA_VERSION,
    NPM_PACKAGE_NAME_REGEX,
    TS_IDENTIFIER_REGEX,
    ValidateNativeBrandConfig,
    type BrandStampTarget,
    type DesktopOpenAppsManifest,
    type DesktopSafeRuntimeBrandConfig,
    type NativeBrandAppConfig,
    type NativeBrandOpenAppConfig,
    type StampedNativeBrandConfig,
} from './BrandAppSchema.js';

/** Options for {@link StampNativeBrand}. */
export interface StampNativeBrandOptions {
    /** Path to `brand-app.config.json` OR an in-memory {@link NativeBrandAppConfig}. */
    readonly ConfigSource: string | NativeBrandAppConfig;
    /** Base directory for resolving relative asset paths when passing an in-memory config. */
    readonly ConfigDir?: string;
    /** Target platform(s) to stamp (`'mobile' | 'desktop' | 'all'`). */
    readonly Target: BrandStampTarget;
    /** Output directory receiving `brand-stamped.json`, generated assets, and manifests. */
    readonly OutputDir: string;
}

/** Result returned by {@link StampNativeBrand}. */
export interface StampNativeBrandResult {
    readonly StampedConfig: StampedNativeBrandConfig;
    readonly StampedConfigPath: string;
    readonly OutputDir: string;
    readonly ThemeCssPath: string;
    readonly DesktopRuntimeConfigPath?: string;
    readonly OpenAppsManifestPath?: string;
    readonly OpenAppsRegistrationsPath?: string;
    readonly GeneratedFiles: readonly string[];
}

function normalizeOpenApps(
    openApps: readonly NativeBrandOpenAppConfig[] | undefined
): DesktopOpenAppsManifest['openApps'] {
    if (!openApps || openApps.length === 0) {
        return [];
    }
    return openApps.map((entry) => {
        const unscoped = entry.packageName.replace(/^@[^/]+\//, '');
        const defaultRoute = unscoped.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        return {
            packageName: entry.packageName,
            moduleName: entry.moduleName ?? null,
            displayName: entry.displayName ?? unscoped,
            routePath: entry.routePath ?? defaultRoute,
            enabled: entry.enabled !== false,
        };
    });
}

/**
 * Projects a validated {@link NativeBrandAppConfig} into a strictly public, zero-secret
 * runtime fallback payload suitable for serving at `app://mj-shell/brand-config.json`.
 */
export function BuildSafeDesktopRuntimeConfig(
    config: NativeBrandAppConfig
): DesktopSafeRuntimeBrandConfig {
    return {
        schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
        slug: config.slug,
        displayName: config.displayName,
        productName: config.identity.desktop.productName,
        brandKitId: config.brandKitId ?? null,
        distributionTier: config.distributionTier,
        api: {
            defaultServerUrl: config.api.defaultServerUrl,
            allowServerSwitching: config.api.allowServerSwitching,
            authDiscoveryMode: config.api.authDiscoveryMode,
        },
        identity: {
            urlScheme: config.identity.urlScheme,
            associatedDomains: [...config.identity.associatedDomains],
        },
        themeFallback: { ...config.themeFallback },
        logos: { ...(config.assets.logos ?? {}) },
        capabilities: {
            tabs: [...config.capabilities.tabs],
            desktopControlEnabled: config.capabilities.desktopControlEnabled,
            realtimeVoiceEnabled: config.capabilities.realtimeVoiceEnabled,
            ...(config.capabilities.wearables ? { wearables: { ...config.capabilities.wearables } } : {}),
        },
        openApps: normalizeOpenApps(config.openApps),
    };
}

/**
 * Generates the deterministic TypeScript OpenApp L3 registration module consumed when
 * compiling a branded DesktopApp Angular bundle with custom OpenApp packages.
 */
export function GenerateOpenAppsRegistrationsSource(manifest: DesktopOpenAppsManifest): string {
    if (!BRAND_SLUG_REGEX.test(manifest.brandSlug)) {
        throw new Error(`Invalid brandSlug "${manifest.brandSlug}" in OpenApps manifest.`);
    }
    const enabledApps = manifest.openApps.filter((app) => app.enabled);
    for (const app of enabledApps) {
        if (!NPM_PACKAGE_NAME_REGEX.test(app.packageName)) {
            throw new Error(`Invalid openApps[].packageName "${app.packageName}" in OpenApps manifest.`);
        }
        if (app.moduleName !== null && !TS_IDENTIFIER_REGEX.test(app.moduleName)) {
            throw new Error(
                `Invalid openApps[].moduleName "${app.moduleName}": must be a valid TypeScript identifier.`
            );
        }
    }
    const lines: string[] = [
        '/**',
        ` * Auto-generated by @memberjunction/native-brand-builder for brand "${manifest.brandSlug}".`,
        ' * Do not edit manually; regenerate via `mj-native-brand stamp`.',
        ' */',
        '',
    ];

    enabledApps.forEach((app, index) => {
        if (app.moduleName) {
            lines.push(`import { ${app.moduleName} as OpenAppModule_${index} } from '${app.packageName}';`);
        } else {
            lines.push(`import * as OpenAppModule_${index} from '${app.packageName}';`);
        }
    });

    lines.push('');
    lines.push('export interface StampedDesktopOpenAppRegistration {');
    lines.push('    readonly PackageName: string;');
    lines.push('    readonly DisplayName: string;');
    lines.push('    readonly RoutePath: string;');
    lines.push('    readonly ModuleRef: object;');
    lines.push('}');
    lines.push('');
    lines.push('export const STAMPED_DESKTOP_OPEN_APPS: ReadonlyArray<StampedDesktopOpenAppRegistration> = [');
    enabledApps.forEach((app, index) => {
        lines.push('    {');
        lines.push(`        PackageName: ${JSON.stringify(app.packageName)},`);
        lines.push(`        DisplayName: ${JSON.stringify(app.displayName)},`);
        lines.push(`        RoutePath: ${JSON.stringify(app.routePath)},`);
        lines.push(`        ModuleRef: OpenAppModule_${index},`);
        lines.push('    },');
    });
    lines.push('];');
    lines.push('');

    return lines.join('\n');
}

function buildBrandThemeCss(config: NativeBrandAppConfig): string {
    const seedsInput: ThemeSeeds = {
        primary: config.themeFallback.primary,
        ...(config.themeFallback.accent ? { accent: config.themeFallback.accent } : {}),
        ...(config.themeFallback.tertiary ? { tertiary: config.themeFallback.tertiary } : {}),
        ...(config.themeFallback.neutralChroma !== undefined
            ? { neutralChroma: config.themeFallback.neutralChroma }
            : {}),
        ...(config.themeFallback.radius !== undefined ? { radius: config.themeFallback.radius } : {}),
        ...(config.themeFallback.fontFamily ? { fontFamily: config.themeFallback.fontFamily } : {}),
        ...(config.themeFallback.fontFamilyMono ? { fontFamilyMono: config.themeFallback.fontFamilyMono } : {}),
    };
    const resolved = ResolveSeeds(seedsInput);
    const derived = Derive(resolved);
    const baseCss = EmitOverlayCss(config.slug, derived);
    const logos: ThemeLogos = config.assets.logos ?? {};
    const hasLogo = Boolean(
        logos.lightMarkURL || logos.darkMarkURL || logos.wordmarkURL || logos.monochromeURL
    );
    return hasLogo ? `${baseCss}\n${EmitLogoOverlayCss(config.slug, logos)}` : baseCss;
}

/**
 * Stamps a validated `brand-app.config.json` into a self-contained output directory containing:
 * - Resized mobile and/or desktop assets (`assets/mobile/*`, `assets/desktop/*`)
 * - Derived `@memberjunction/theme-engine` fallback CSS (`theme/brand-theme.css`)
 * - Safe runtime brand fallback JSON (`desktop/brand-config.json`)
 * - OpenApp L3 manifest & TypeScript registration module (`desktop/open-apps-manifest.json`, `desktop/open-apps-registrations.ts`)
 * - Resolved `brand-stamped.json` consumed by `MobileApp/app.config.ts` and `DesktopApp/electron-builder.config.mjs`
 */
export function StampNativeBrand(options: StampNativeBrandOptions): StampNativeBrandResult {
    const loaded =
        typeof options.ConfigSource === 'string'
            ? LoadNativeBrandConfigFromFile(options.ConfigSource)
            : {
                  ConfigPath: null,
                  ConfigDir: path.resolve(options.ConfigDir ?? process.cwd()),
                  Config: ValidateNativeBrandConfig(options.ConfigSource),
              };

    const config = loaded.Config;
    const outputDir = path.resolve(options.OutputDir);
    fs.mkdirSync(outputDir, { recursive: true });

    const assetResult = GenerateNativeBrandAssets({
        Config: config,
        ConfigDir: loaded.ConfigDir,
        OutputDir: outputDir,
        Target: options.Target,
    });

    const themeDir = path.join(outputDir, 'theme');
    fs.mkdirSync(themeDir, { recursive: true });
    const themeCssPath = path.join(themeDir, 'brand-theme.css');
    fs.writeFileSync(themeCssPath, `${buildBrandThemeCss(config)}\n`, 'utf8');

    const normalizedOpenApps = normalizeOpenApps(config.openApps);
    const desktopRuntimeConfig = BuildSafeDesktopRuntimeConfig(config);

    const allGeneratedFiles: string[] = [...assetResult.GeneratedFiles, themeCssPath];
    let desktopRuntimeConfigPath: string | undefined;
    let openAppsManifestPath: string | undefined;
    let openAppsRegistrationsPath: string | undefined;

    if (options.Target === 'desktop' || options.Target === 'all') {
        const desktopDir = path.join(outputDir, 'desktop');
        fs.mkdirSync(desktopDir, { recursive: true });

        desktopRuntimeConfigPath = path.join(desktopDir, 'brand-config.json');
        fs.writeFileSync(
            desktopRuntimeConfigPath,
            `${JSON.stringify(desktopRuntimeConfig, null, 2)}\n`,
            'utf8'
        );

        const openAppsManifest: DesktopOpenAppsManifest = {
            schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
            brandSlug: config.slug,
            openApps: normalizedOpenApps,
        };
        openAppsManifestPath = path.join(desktopDir, 'open-apps-manifest.json');
        fs.writeFileSync(
            openAppsManifestPath,
            `${JSON.stringify(openAppsManifest, null, 2)}\n`,
            'utf8'
        );

        openAppsRegistrationsPath = path.join(desktopDir, 'open-apps-registrations.ts');
        fs.writeFileSync(
            openAppsRegistrationsPath,
            GenerateOpenAppsRegistrationsSource(openAppsManifest),
            'utf8'
        );

        allGeneratedFiles.push(
            desktopRuntimeConfigPath,
            openAppsManifestPath,
            openAppsRegistrationsPath
        );
    }

    const stampedConfig: StampedNativeBrandConfig = {
        schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
        target: options.Target,
        slug: config.slug,
        displayName: config.displayName,
        brandKitId: config.brandKitId ?? null,
        distributionTier: config.distributionTier,
        api: config.api,
        identity: config.identity,
        themeFallback: config.themeFallback,
        capabilities: config.capabilities,
        updates: config.updates,
        logos: { ...(config.assets.logos ?? {}) },
        openApps: normalizedOpenApps,
        assets: {
            splashBackgroundColor: config.assets.splashBackgroundColor,
            ...(assetResult.Mobile ? { mobile: assetResult.Mobile } : {}),
            ...(assetResult.Desktop ? { desktop: assetResult.Desktop } : {}),
        },
        themeCssPath,
        ...(desktopRuntimeConfigPath ? { desktopRuntimeConfigPath } : {}),
        ...(openAppsManifestPath ? { openAppsManifestPath } : {}),
        ...(openAppsRegistrationsPath ? { openAppsRegistrationsPath } : {}),
        desktopRuntimeConfig,
    };

    const stampedConfigPath = path.join(outputDir, 'brand-stamped.json');
    fs.writeFileSync(stampedConfigPath, `${JSON.stringify(stampedConfig, null, 2)}\n`, 'utf8');
    allGeneratedFiles.push(stampedConfigPath);

    return {
        StampedConfig: stampedConfig,
        StampedConfigPath: stampedConfigPath,
        OutputDir: outputDir,
        ThemeCssPath: themeCssPath,
        ...(desktopRuntimeConfigPath ? { DesktopRuntimeConfigPath: desktopRuntimeConfigPath } : {}),
        ...(openAppsManifestPath ? { OpenAppsManifestPath: openAppsManifestPath } : {}),
        ...(openAppsRegistrationsPath ? { OpenAppsRegistrationsPath: openAppsRegistrationsPath } : {}),
        GeneratedFiles: allGeneratedFiles.sort(),
    };
}
