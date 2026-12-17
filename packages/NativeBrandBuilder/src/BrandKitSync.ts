/**
 * @fileoverview Syncs white-label `brand-app.config.json` fallback seeds, radius, typography,
 * and logos from a live MJAPI (`GET /auth/login-screen` and optional GraphQL `MJ: Brand Kits`).
 *
 * @module @memberjunction/native-brand-builder
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { ThemeEngine, type BrandKitResolvedSnapshot } from '@memberjunction/theme-engine';
import {
    LoadNativeBrandConfigFromFile,
    ValidateNativeBrandConfig,
    type NativeBrandAppConfig,
    type NativeBrandLogoUrls,
} from './BrandAppSchema.js';

const VALID_HEX_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const DEFAULT_SYNC_TIMEOUT_MS = 10_000; // 10s network timeout when syncing pre-auth branding from MJAPI

/** Subset of the public `GET /auth/login-screen` JSON payload returned by MJAPI. */
export interface LoginScreenSyncPayload {
    // case-violation-ok-legacy-back-compat: mirrors ScopedPublicLoginScreen API response from @memberjunction/server
    DisplayName?: string | null;
    // case-violation-ok-legacy-back-compat: mirrors PublicLoginScreen API response from @memberjunction/theme-engine
    ThemeName?: string | null;
    // case-violation-ok-legacy-back-compat: mirrors PublicLoginScreen API response from @memberjunction/theme-engine
    Seeds?: {
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        primary?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        accent?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        tertiary?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        neutralChroma?: number;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        radius?: number;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        fontFamily?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase fields from @memberjunction/theme-engine
        fontFamilyMono?: string;
    } | null;
    // case-violation-ok-legacy-back-compat: mirrors PublicLoginScreen API response from @memberjunction/theme-engine
    Logos?: NativeBrandLogoUrls | null;
}

/** Injectable HTTP fetch signature for deterministic unit testing. */
export type SyncFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Options for {@link SyncBrandKitFromApi}. */
export interface SyncBrandKitFromApiOptions {
    /** Path to `brand-app.config.json`. */
    readonly ConfigPath: string;
    /** Base MJAPI URL (e.g. `https://api.acme-assoc.org` or `https://api.acme-assoc.org/graphql`). */
    readonly ApiUrl: string;
    /** Optional `?appSlug=` override (defaults to `config.slug`). */
    readonly AppSlug?: string;
    /** Optional `MJ: Brand Kits` ID override (defaults to `config.brandKitId`). */
    readonly BrandKitId?: string;
    /** Optional bearer JWT used to query `MJ: Brand Kits` via GraphQL when `BrandKitId` is set. */
    readonly AuthToken?: string;
    /** Optional output file path (defaults to overwriting `ConfigPath` unless `DryRun` is true). */
    readonly OutputPath?: string;
    /** When `true`, returns the merged config without writing to disk. */
    readonly DryRun?: boolean;
    /** Optional custom `fetch` implementation for unit tests. */
    readonly FetchFn?: SyncFetchFn;
    /** Optional request timeout in milliseconds. */
    readonly TimeoutMs?: number;
}

/** Result returned by {@link SyncBrandKitFromApi}. */
export interface SyncBrandKitResult {
    readonly UpdatedConfig: NativeBrandAppConfig;
    readonly SourceEndpoint: string;
    readonly UpdatedFields: readonly string[];
    readonly WrittenPath: string | null;
}

/**
 * Normalizes a user-supplied MJAPI base URL by removing trailing slashes and a trailing `/graphql`
 * segment so `/auth/login-screen` and `/graphql` endpoints resolve predictably.
 */
export function NormalizeApiBaseUrl(rawApiUrl: string): string {
    const trimmed = rawApiUrl.trim().replace(/\/+$/, '');
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`API URL must use http:// or https:// (received "${rawApiUrl}").`);
    }
    return trimmed.replace(/\/graphql$/i, '');
}

/**
 * Pure merge helper applying a `GET /auth/login-screen` payload and optional `MJ: Brand Kits`
 * snapshot onto an existing validated {@link NativeBrandAppConfig}.
 */
export function ApplyBrandKitPayloadToConfig(
    baseConfig: NativeBrandAppConfig,
    loginScreen: LoginScreenSyncPayload | null,
    brandKitSnapshot: BrandKitResolvedSnapshot | null = null
): { readonly Config: NativeBrandAppConfig; readonly UpdatedFields: readonly string[] } {
    const updatedFields: string[] = [];
    const nextTheme = { ...baseConfig.themeFallback };
    const nextLogos: NativeBrandLogoUrls = { ...(baseConfig.assets.logos ?? {}) };

    if (brandKitSnapshot) {
        const derived = ThemeEngine.DeriveBrandKitTokenOverrides(brandKitSnapshot);
        applySeedsPatch(nextTheme, derived.seedsPatch, updatedFields);
        applyLogosPatch(nextLogos, derived.logos, updatedFields);
    }

    if (loginScreen?.Seeds) {
        applySeedsPatch(nextTheme, loginScreen.Seeds, updatedFields);
    }
    if (loginScreen?.Logos) {
        applyLogosPatch(nextLogos, loginScreen.Logos, updatedFields);
    }

    const hasLogos = Object.keys(nextLogos).length > 0;
    const candidate: NativeBrandAppConfig = {
        ...baseConfig,
        themeFallback: nextTheme,
        assets: {
            ...baseConfig.assets,
            ...(hasLogos ? { logos: nextLogos } : {}),
        },
    };

    const validated = ValidateNativeBrandConfig(candidate);
    return {
        Config: validated,
        UpdatedFields: Array.from(new Set(updatedFields)).sort(),
    };
}

function applySeedsPatch(
    target: NativeBrandAppConfig['themeFallback'],
    patch: Partial<NativeBrandAppConfig['themeFallback']>,
    updatedFields: string[]
): void {
    if (typeof patch.primary === 'string' && VALID_HEX_REGEX.test(patch.primary.trim())) {
        const hex = patch.primary.trim();
        if (target.primary !== hex) {
            target.primary = hex;
            updatedFields.push('themeFallback.primary');
        }
    }
    if (typeof patch.accent === 'string' && VALID_HEX_REGEX.test(patch.accent.trim())) {
        const hex = patch.accent.trim();
        if (target.accent !== hex) {
            target.accent = hex;
            updatedFields.push('themeFallback.accent');
        }
    }
    if (typeof patch.tertiary === 'string' && VALID_HEX_REGEX.test(patch.tertiary.trim())) {
        const hex = patch.tertiary.trim();
        if (target.tertiary !== hex) {
            target.tertiary = hex;
            updatedFields.push('themeFallback.tertiary');
        }
    }
    if (typeof patch.neutralChroma === 'number' && Number.isFinite(patch.neutralChroma)) {
        if (target.neutralChroma !== patch.neutralChroma) {
            target.neutralChroma = patch.neutralChroma;
            updatedFields.push('themeFallback.neutralChroma');
        }
    }
    if (typeof patch.radius === 'number' && Number.isFinite(patch.radius)) {
        if (target.radius !== patch.radius) {
            target.radius = patch.radius;
            updatedFields.push('themeFallback.radius');
        }
    }
    if (typeof patch.fontFamily === 'string' && patch.fontFamily.trim().length > 0) {
        const font = patch.fontFamily.trim();
        if (target.fontFamily !== font) {
            target.fontFamily = font;
            updatedFields.push('themeFallback.fontFamily');
        }
    }
    if (typeof patch.fontFamilyMono === 'string' && patch.fontFamilyMono.trim().length > 0) {
        const font = patch.fontFamilyMono.trim();
        if (target.fontFamilyMono !== font) {
            target.fontFamilyMono = font;
            updatedFields.push('themeFallback.fontFamilyMono');
        }
    }
}

function applyLogosPatch(
    target: NativeBrandLogoUrls,
    patch: NativeBrandLogoUrls,
    updatedFields: string[]
): void {
    const keys: ReadonlyArray<keyof NativeBrandLogoUrls> = [
        'lightMarkURL',
        'darkMarkURL',
        'wordmarkURL',
        'monochromeURL',
    ];
    for (const key of keys) {
        const candidate = patch[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0 && target[key] !== candidate.trim()) {
            target[key] = candidate.trim();
            updatedFields.push(`assets.logos.${key}`);
        }
    }
}

async function fetchJsonWithTimeout<T>(
    url: string,
    init: RequestInit,
    fetchFn: SyncFetchFn,
    timeoutMs: number
): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(url, { ...init, signal: controller.signal });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} from ${url}`);
        }
        return (await response.json()) as T;
    } finally {
        clearTimeout(timer);
    }
}

interface GraphQlBrandKitResponse {
    data?: {
        MJBrandKit?: {
            ID: string;
            Name?: string;
            Configuration?: string | BrandKitResolvedSnapshot['Configuration'];
        } | null;
    };
}

async function tryFetchBrandKitSnapshotViaGraphQl(
    apiBaseUrl: string,
    brandKitId: string,
    authToken: string,
    fetchFn: SyncFetchFn,
    timeoutMs: number
): Promise<BrandKitResolvedSnapshot | null> {
    const graphqlUrl = `${apiBaseUrl}/graphql`;
    const query = `
      query GetNativeBrandKit($id: String!) {
        MJBrandKit(ID: $id) {
          ID
          Name
          Configuration
        }
      }
    `;
    try {
        const payload = await fetchJsonWithTimeout<GraphQlBrandKitResponse>(
            graphqlUrl,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({ query, variables: { id: brandKitId } }),
            },
            fetchFn,
            timeoutMs
        );
        const kit = payload.data?.MJBrandKit;
        if (!kit) {
            return null;
        }
        const parsedConfig =
            typeof kit.Configuration === 'string'
                ? (JSON.parse(kit.Configuration) as BrandKitResolvedSnapshot['Configuration'])
                : kit.Configuration;
        return {
            BrandKit: { ID: kit.ID, Name: kit.Name },
            Configuration: parsedConfig,
        };
    } catch {
        return null;
    }
}

/**
 * Fetches pre-auth branding from `GET <api>/auth/login-screen?appSlug=<slug>` (and optionally
 * `MJ: Brand Kits` via GraphQL when `BrandKitId` + `AuthToken` are provided), merges the
 * resolved palette/radius/typography/logos into `brand-app.config.json`, and writes it cleanly.
 */
export async function SyncBrandKitFromApi(
    options: SyncBrandKitFromApiOptions
): Promise<SyncBrandKitResult> {
    const loaded = LoadNativeBrandConfigFromFile(options.ConfigPath);
    const apiBaseUrl = NormalizeApiBaseUrl(options.ApiUrl);
    const slug = (options.AppSlug ?? loaded.Config.slug).trim().toLowerCase();
    const loginScreenUrl = `${apiBaseUrl}/auth/login-screen?appSlug=${encodeURIComponent(slug)}`;
    const fetchFn: SyncFetchFn = options.FetchFn ?? fetch;
    const timeoutMs = options.TimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;

    const loginScreen = await fetchJsonWithTimeout<LoginScreenSyncPayload>(
        loginScreenUrl,
        { method: 'GET', headers: { Accept: 'application/json' } },
        fetchFn,
        timeoutMs
    );

    const targetBrandKitId = (options.BrandKitId ?? loaded.Config.brandKitId ?? '').trim();
    const brandKitSnapshot =
        targetBrandKitId.length > 0 && options.AuthToken
            ? await tryFetchBrandKitSnapshotViaGraphQl(
                  apiBaseUrl,
                  targetBrandKitId,
                  options.AuthToken,
                  fetchFn,
                  timeoutMs
              )
            : null;

    const merged = ApplyBrandKitPayloadToConfig(loaded.Config, loginScreen, brandKitSnapshot);

    let writtenPath: string | null = null;
    if (!options.DryRun) {
        const destPath = path.resolve(options.OutputPath ?? loaded.ConfigPath);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, `${JSON.stringify(merged.Config, null, 2)}\n`, 'utf8');
        writtenPath = destPath;
    }

    return {
        UpdatedConfig: merged.Config,
        SourceEndpoint: loginScreenUrl,
        UpdatedFields: merged.UpdatedFields,
        WrittenPath: writtenPath,
    };
}
