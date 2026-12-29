/**
 * @fileoverview Syncs white-label `brand-app.config.json` fallback seeds, radius, typography,
 * and logos from a live MJAPI (`GET /auth/login-screen` and optional GraphQL `MJ: Brand Kits`).
 *
 * @module @memberjunction/native-brand-builder
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    ThemeEngine,
    type BrandKitAssetSnapshotEntry,
    type BrandKitResolvedSnapshot,
    type BrandKitStyleSnapshot,
    type BrandKitWebTokensSnapshot,
} from '@memberjunction/theme-engine';
import {
    LoadNativeBrandConfigFromFile,
    SAFE_CSS_FONT_STACK_REGEX,
    SAFE_LOGO_URL_REGEX,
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

function isLoopbackHost(hostname: string): boolean {
    const lower = hostname.toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

/**
 * Enforces HTTPS (or loopback `http://localhost` / `127.0.0.1` / `[::1]`) before transmitting
 * bearer credentials so JWTs are never sent in cleartext across non-loopback networks.
 */
export function AssertSafeAuthTokenTransportUrl(apiBaseUrl: string): void {
    const parsed = new URL(apiBaseUrl);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
        throw new Error(
            `Refusing to send bearer AuthToken over cleartext "${parsed.protocol}//${parsed.host}". Use https:// or loopback http://localhost.`
        );
    }
}

/**
 * Normalizes a user-supplied MJAPI base URL by removing trailing slashes and a trailing `/graphql`
 * segment so `/auth/login-screen` and `/graphql` endpoints resolve predictably.
 */
export function NormalizeApiBaseUrl(rawApiUrl: string): string {
    const rawTrimmed = rawApiUrl.trim();
    let trimEnd = rawTrimmed.length;
    while (trimEnd > 0 && rawTrimmed[trimEnd - 1] === '/') {
        trimEnd--;
    }
    const trimmed = rawTrimmed.slice(0, trimEnd);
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
    if (typeof patch.fontFamily === 'string' && SAFE_CSS_FONT_STACK_REGEX.test(patch.fontFamily.trim())) {
        const font = patch.fontFamily.trim();
        if (target.fontFamily !== font) {
            target.fontFamily = font;
            updatedFields.push('themeFallback.fontFamily');
        }
    }
    if (typeof patch.fontFamilyMono === 'string' && SAFE_CSS_FONT_STACK_REGEX.test(patch.fontFamilyMono.trim())) {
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
        const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
        if (trimmed.length > 0 && SAFE_LOGO_URL_REGEX.test(trimmed) && target[key] !== trimmed) {
            target[key] = trimmed;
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

interface GraphQlErrorEntry {
    readonly message?: string;
}

interface GetEntityRecordGraphQlResponse {
    readonly data?: {
        readonly GetEntityRecord?: {
            readonly EntityID?: string;
            readonly EntityName?: string;
            readonly Data?: string | Record<string, unknown> | null;
            readonly Record?: string | Record<string, unknown> | null;
        } | null;
    };
    readonly errors?: readonly GraphQlErrorEntry[];
}

const GET_ENTITY_RECORD_QUERY = `
query GetEntityRecord($EntityName: String!, $PrimaryKey: [KeyValuePairInputType!]!) {
  GetEntityRecord(EntityName: $EntityName, PrimaryKey: $PrimaryKey) {
    EntityID
    EntityName
    Data
  }
}
`.trim();

function parseJsonValue<T>(raw: unknown): T | null {
    if (raw === null || raw === undefined) {
        return null;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
            return null;
        }
        return JSON.parse(trimmed) as T;
    }
    if (typeof raw === 'object') {
        return raw as T;
    }
    return null;
}

function parseRecordObject(raw: unknown): Record<string, unknown> | null {
    const parsed = parseJsonValue<unknown>(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
    }
    return null;
}

function formatGraphQlErrors(errors: readonly GraphQlErrorEntry[] | undefined): string {
    if (!errors || errors.length === 0) {
        return '';
    }
    return errors
        .map((e) => (typeof e?.message === 'string' && e.message.trim().length > 0 ? e.message.trim() : 'Unknown GraphQL error'))
        .join('; ');
}

async function fetchEntityRecordById(
    graphqlUrl: string,
    entityName: string,
    recordId: string,
    authToken: string,
    fetchFn: SyncFetchFn,
    timeoutMs: number
): Promise<Record<string, unknown> | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
        response = await fetchFn(graphqlUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
                query: GET_ENTITY_RECORD_QUERY,
                variables: {
                    EntityName: entityName,
                    PrimaryKey: [{ FieldName: 'ID', Value: recordId }], // pk-literal-ok: MJ: Brand Kits and MJ: Brand Kit Versions are fixed core MJ entities keyed by ID
                },
            }),
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timer);
    }

    let payload: GetEntityRecordGraphQlResponse | null = null;
    try {
        payload = (await response.json()) as GetEntityRecordGraphQlResponse;
    } catch {
        payload = null;
    }

    const gqlErrorSummary = formatGraphQlErrors(payload?.errors);
    if (!response.ok) {
        const detail = gqlErrorSummary ? `: ${gqlErrorSummary}` : '';
        throw new Error(`GraphQL GetEntityRecord("${entityName}") failed with HTTP ${response.status}${detail}`);
    }
    if (gqlErrorSummary) {
        throw new Error(`GraphQL GetEntityRecord("${entityName}") returned errors: ${gqlErrorSummary}`);
    }

    const recordEnvelope = payload?.data?.GetEntityRecord;
    if (!recordEnvelope) {
        return null;
    }
    const rawRow = recordEnvelope.Data !== undefined ? recordEnvelope.Data : recordEnvelope.Record;
    return parseRecordObject(rawRow);
}

async function fetchBrandKitSnapshotViaGraphQl(
    apiBaseUrl: string,
    brandKitId: string,
    authToken: string,
    fetchFn: SyncFetchFn,
    timeoutMs: number
): Promise<BrandKitResolvedSnapshot> {
    AssertSafeAuthTokenTransportUrl(apiBaseUrl);
    const graphqlUrl = `${apiBaseUrl}/graphql`;
    const kitRow = await fetchEntityRecordById(
        graphqlUrl,
        'MJ: Brand Kits',
        brandKitId,
        authToken,
        fetchFn,
        timeoutMs
    );
    if (!kitRow) {
        throw new Error(`Brand Kit "${brandKitId}" was not found via GetEntityRecord("MJ: Brand Kits").`);
    }

    const publishedVersionId =
        typeof kitRow['CurrentPublishedVersionID'] === 'string' && kitRow['CurrentPublishedVersionID'].trim().length > 0
            ? kitRow['CurrentPublishedVersionID'].trim()
            : null;
    const versionRow = publishedVersionId
        ? await fetchEntityRecordById(
              graphqlUrl,
              'MJ: Brand Kit Versions',
              publishedVersionId,
              authToken,
              fetchFn,
              timeoutMs
          )
        : null;

    const kitStyle = parseJsonValue<BrandKitStyleSnapshot>(kitRow['Style']);
    const kitConfig = parseRecordObject(kitRow['Configuration']);
    const versionConfig = parseRecordObject(versionRow?.['Configuration']);
    const versionAssets = parseJsonValue<BrandKitAssetSnapshotEntry[]>(versionRow?.['AssetSnapshot']);

    const resolvedStyle =
        parseJsonValue<BrandKitStyleSnapshot>(versionConfig?.['Style']) ??
        kitStyle ??
        parseJsonValue<BrandKitStyleSnapshot>(kitConfig?.['Style']);
    const resolvedWebTokens =
        parseJsonValue<BrandKitWebTokensSnapshot>(versionConfig?.['WebTokens']) ??
        parseJsonValue<BrandKitWebTokensSnapshot>(kitConfig?.['WebTokens']);
    const kitName = typeof kitRow['Name'] === 'string' ? kitRow['Name'] : undefined;
    const versionNumber = typeof versionRow?.['VersionNumber'] === 'number' ? versionRow['VersionNumber'] : undefined;

    return {
        BrandKit: { ID: String(kitRow['ID'] ?? brandKitId), ...(kitName ? { Name: kitName } : {}) },
        ...(versionRow && publishedVersionId
            ? {
                  BrandKitVersion: {
                      ID: String(versionRow['ID'] ?? publishedVersionId),
                      ...(versionNumber !== undefined ? { VersionNumber: versionNumber } : {}),
                  },
              }
            : {}),
        Style: resolvedStyle,
        WebTokens: resolvedWebTokens,
        ...(Array.isArray(versionAssets) ? { AssetSnapshot: versionAssets } : {}),
    };
}

/**
 * Fetches pre-auth branding from `GET <api>/auth/login-screen?appSlug=<slug>` (and optionally
 * `MJ: Brand Kits` + `MJ: Brand Kit Versions` via `GetEntityRecord` when `BrandKitId` + `AuthToken`
 * are provided), merges the resolved palette/radius/typography/logos into `brand-app.config.json`,
 * and writes it cleanly.
 */
export async function SyncBrandKitFromApi(
    options: SyncBrandKitFromApiOptions
): Promise<SyncBrandKitResult> {
    const loaded = LoadNativeBrandConfigFromFile(options.ConfigPath);
    const apiBaseUrl = NormalizeApiBaseUrl(options.ApiUrl);
    const authToken = options.AuthToken?.trim();
    if (authToken) {
        AssertSafeAuthTokenTransportUrl(apiBaseUrl);
    }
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
        targetBrandKitId.length > 0 && authToken
            ? await fetchBrandKitSnapshotViaGraphQl(
                  apiBaseUrl,
                  targetBrandKitId,
                  authToken,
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
