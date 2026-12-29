/**
 * @fileoverview `RuntimeBrandKitHydrator` — Runtime Brand Kit & Theme Engine Hydration
 * for the MemberJunction Browser Extension.
 *
 * Bridges `@memberjunction/theme-engine` (`Derive`, `EmitOverlayCss`, `SanitizeThemeSeeds`)
 * with the Browser Extension Side Panel and Content Script Coach-Mark overlay so:
 * 1. Build-time baked `mj-extension-brand.json` seeds render instantly at 0ms startup.
 * 2. When a user signs into their MemberJunction server (`MJAPI`), any tenant `MJ: Brand Kits`
 *    record or `IAgentSettings.BrowserExtension.BrandKitID` override dynamically updates the
 *    extension's `--mj-*` CSS custom properties without rebuilding the extension binary.
 *
 * @module @memberjunction/browser-extension-core
 */

import {
    Derive,
    EmitOverlayCss,
    MJ_DEFAULT_SEEDS,
    SanitizeThemeSeeds,
    type DerivedTheme,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';
import type { ExtensionBrandProfile } from '../types/extension-types.js';

/**
 * Hydrated brand theme bundle ready to inject into the Side Panel `<style>` tag
 * and Content Script Coach-Mark Shadow DOM.
 */
export interface HydratedExtensionBrandTheme {
    /** Brand slug (e.g. `'mj-copilot'`, `'acme-assist'`, `'northwind-portal'`). */
    BrandSlug: string;
    /** Display name of the extension brand. */
    BrandName: string;
    /** Assistant persona display name (e.g. `'MJ Co-Pilot'`, `'Acme Assist'`, `'Northwind'`). */
    AssistantDisplayName: string;
    /** Tagline or subtitle displayed in the Side Panel header. */
    Tagline: string;
    /** Derived `@memberjunction/theme-engine` theme (ramps, light/dark semantic maps, contrast report). */
    Derived: DerivedTheme;
    /** Scoped CSS overlay (`[data-theme-overlay="<BrandSlug>"] { ... }`) + `:root` semantic variables. */
    StylesheetCss: string;
}

const SANS_FALLBACK_STACK = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif';
const MONO_FALLBACK_STACK = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

/**
 * Ensures brand-kit font families (e.g. `"MJ Sans"` or `"Instrument Sans"`) always end
 * with a cross-platform generic fallback stack so browsers never fall back to Times/serif
 * when a custom webfont is not installed locally.
 */
export function EnsureFontFallbackStack(fontFamily: string | undefined, kind: 'sans' | 'mono'): string {
    const trimmed = (fontFamily ?? '').trim();
    if (!trimmed) {
        return kind === 'mono' ? MONO_FALLBACK_STACK : SANS_FALLBACK_STACK;
    }
    const lower = trimmed.toLowerCase();
    if (kind === 'mono') {
        return lower.includes('monospace') ? trimmed : `${trimmed}, ${MONO_FALLBACK_STACK}`;
    }
    if (lower.includes('sans-serif') || lower.includes('system-ui') || lower.includes('serif')) {
        return trimmed;
    }
    return `${trimmed}, ${SANS_FALLBACK_STACK}`;
}

/**
 * Resolved logos returned from `GET /auth/login-screen?appSlug=<slug>`.
 */
export interface RuntimeLoginScreenLogos {
    LightMarkURL?: string;
    DarkMarkURL?: string;
}

/**
 * Result of live runtime BrandKit hydration via `GET /auth/login-screen?appSlug=<slug>`.
 */
export interface RuntimeLoginScreenHydrationResult {
    /** Hydrated theme (either from remote `/auth/login-screen` or build-stamped fallback). */
    Theme: HydratedExtensionBrandTheme;
    /** Indicates whether the theme came from the remote endpoint or fell back to the build-stamped profile. */
    Source: 'remote' | 'fallback';
    /** Optional validated remote logo URLs for light and dark surfaces. */
    Logos?: RuntimeLoginScreenLogos;
    /** Optional remote display name override. */
    DisplayName?: string;
}

/**
 * Hydrates `@memberjunction/theme-engine` token contracts from an {@link ExtensionBrandProfile}
 * or a runtime `MJ: Brand Kits` seed payload.
 */
export class RuntimeBrandKitHydrator {
    /** 5-second default timeout when probing `/auth/login-screen` during extension boot or connect. */
    public static readonly DEFAULT_LOGIN_SCREEN_TIMEOUT_MS = 5_000;

    /**
     * Builds the unauthenticated `GET /auth/login-screen?appSlug=<slug>` URL from a GraphQL or base server URL.
     * Returns `null` when `serverUrl` is not a valid `http:` or `https:` URL.
     */
    public BuildLoginScreenUrl(serverUrl: string, appSlug?: string): string | null {
        const trimmed = (serverUrl ?? '').trim();
        if (!trimmed) {
            return null;
        }
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return null;
            }
            const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/graphql$/i, '');
            const base = `${parsed.origin}${cleanPath}`;
            const slug = (appSlug ?? '').trim();
            return slug
                ? `${base}/auth/login-screen?appSlug=${encodeURIComponent(slug)}`
                : `${base}/auth/login-screen`;
        } catch {
            return null;
        }
    }

    /**
     * Fetches `GET /auth/login-screen?appSlug=<slug>` from `serverUrl` and hydrates a runtime
     * BrandKit override via {@link HydrateRuntimeBrandKitOverride}.
     *
     * When `AppSlug` (or `baseProfile.BrandSlug`) is specified, compares the slug-scoped response
     * against an unscoped `GET /auth/login-screen` request and keeps the build-stamped profile when
     * `Seeds`, `Logos`, and `DisplayName` are identical (preventing an unknown white-label slug
     * from being silently overwritten by a server's default theme). Falls back cleanly to
     * {@link HydrateFromBrandProfile} when offline, timed out, or returning non-2xx/invalid JSON.
     */
    public async FetchAndHydrateFromLoginScreen(
        baseProfile: ExtensionBrandProfile,
        serverUrl: string,
        options?: {
            AppSlug?: string;
            FetchImpl?: typeof fetch;
            TimeoutMs?: number;
        }
    ): Promise<RuntimeLoginScreenHydrationResult> {
        const fallbackTheme = this.HydrateFromBrandProfile(baseProfile);
        const targetSlug = (options?.AppSlug ?? baseProfile.BrandSlug ?? '').trim();
        const url = this.BuildLoginScreenUrl(serverUrl, targetSlug || undefined);
        const fetchFn = options?.FetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
        if (!url || !fetchFn) {
            return { Theme: fallbackTheme, Source: 'fallback' };
        }

        const timeoutMs = options?.TimeoutMs ?? RuntimeBrandKitHydrator.DEFAULT_LOGIN_SCREEN_TIMEOUT_MS;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

        try {
            const scopedPayload = await this.fetchParsedLoginScreenPayload(
                fetchFn,
                url,
                controller?.signal
            );
            if (!scopedPayload) {
                return { Theme: fallbackTheme, Source: 'fallback' };
            }

            if (targetSlug) {
                const unscopedUrl = this.BuildLoginScreenUrl(serverUrl);
                if (unscopedUrl && unscopedUrl !== url) {
                    const unscopedPayload = await this.fetchParsedLoginScreenPayload(
                        fetchFn,
                        unscopedUrl,
                        controller?.signal
                    );
                    if (
                        unscopedPayload &&
                        this.areLoginScreenPayloadsEquivalent(scopedPayload, unscopedPayload)
                    ) {
                        return { Theme: fallbackTheme, Source: 'fallback' };
                    }
                }
            }

            const hydrated = this.HydrateRuntimeBrandKitOverride(baseProfile, {
                Name: scopedPayload.DisplayName,
                SeedsJson: scopedPayload.Seeds,
            });

            return {
                Theme: hydrated,
                Source: 'remote',
                DisplayName: scopedPayload.DisplayName,
                Logos: scopedPayload.Logos,
            };
        } catch {
            return { Theme: fallbackTheme, Source: 'fallback' };
        } finally {
            if (timer !== null) {
                clearTimeout(timer);
            }
        }
    }

    private async fetchParsedLoginScreenPayload(
        fetchFn: typeof fetch,
        url: string,
        signal?: AbortSignal
    ): Promise<{
        Seeds?: string | Record<string, unknown>;
        DisplayName?: string;
        Logos?: RuntimeLoginScreenLogos;
    } | null> {
        try {
            const resp = await fetchFn(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal,
            });
            if (!resp.ok) {
                return null;
            }
            const raw: unknown = await resp.json();
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                return null;
            }
            const payload = raw as Record<string, unknown>;
            const seedsCandidate = payload['Seeds'] ?? payload['ThemeSeeds'] ?? payload['SeedsJson'];
            const nameCandidate =
                (typeof payload['DisplayName'] === 'string' && payload['DisplayName'].trim()) ||
                (typeof payload['ThemeName'] === 'string' && payload['ThemeName'].trim()) ||
                undefined;
            const logos = this.extractSafeLogos(payload['Logos']);
            const validSeeds =
                typeof seedsCandidate === 'string'
                    ? seedsCandidate.trim().length > 0
                        ? seedsCandidate
                        : undefined
                    : seedsCandidate && typeof seedsCandidate === 'object' && !Array.isArray(seedsCandidate)
                      ? (seedsCandidate as Record<string, unknown>)
                      : undefined;

            if (!validSeeds && !nameCandidate && !logos) {
                return null;
            }
            return {
                Seeds: validSeeds,
                DisplayName: nameCandidate,
                Logos: logos,
            };
        } catch {
            return null;
        }
    }

    private areLoginScreenPayloadsEquivalent(
        a: {
            Seeds?: string | Record<string, unknown>;
            DisplayName?: string;
            Logos?: RuntimeLoginScreenLogos;
        },
        b: {
            Seeds?: string | Record<string, unknown>;
            DisplayName?: string;
            Logos?: RuntimeLoginScreenLogos;
        }
    ): boolean {
        if ((a.DisplayName ?? null) !== (b.DisplayName ?? null)) {
            return false;
        }
        if (
            (a.Logos?.LightMarkURL ?? null) !== (b.Logos?.LightMarkURL ?? null) ||
            (a.Logos?.DarkMarkURL ?? null) !== (b.Logos?.DarkMarkURL ?? null)
        ) {
            return false;
        }
        return this.canonicalizeSeeds(a.Seeds) === this.canonicalizeSeeds(b.Seeds);
    }

    private canonicalizeSeeds(seeds: string | Record<string, unknown> | undefined): string {
        if (seeds === undefined) {
            return 'null';
        }
        let parsed: unknown = seeds;
        if (typeof seeds === 'string') {
            try {
                parsed = JSON.parse(seeds);
            } catch {
                return JSON.stringify(seeds.trim());
            }
        }
        return this.stableStringify(parsed);
    }

    private stableStringify(value: unknown): string {
        if (value === null || value === undefined) {
            return 'null';
        }
        if (typeof value !== 'object') {
            return JSON.stringify(value);
        }
        if (Array.isArray(value)) {
            return `[${value.map((item) => this.stableStringify(item)).join(',')}]`;
        }
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([ka], [kb]) => ka.localeCompare(kb));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${this.stableStringify(v)}`).join(',')}}`;
    }

    private extractSafeLogos(rawLogos: unknown): RuntimeLoginScreenLogos | undefined {
        if (!rawLogos || typeof rawLogos !== 'object' || Array.isArray(rawLogos)) {
            return undefined;
        }
        const record = rawLogos as Record<string, unknown>;
        const lightMark = this.sanitizeHttpLogoUrl(record['lightMarkURL'] ?? record['LightMarkURL']);
        const darkMark = this.sanitizeHttpLogoUrl(record['darkMarkURL'] ?? record['DarkMarkURL']);
        if (!lightMark && !darkMark) {
            return undefined;
        }
        return {
            ...(lightMark ? { LightMarkURL: lightMark } : {}),
            ...(darkMark ? { DarkMarkURL: darkMark } : {}),
        };
    }

    private sanitizeHttpLogoUrl(candidate: unknown): string | undefined {
        if (typeof candidate !== 'string' || !candidate.trim()) {
            return undefined;
        }
        try {
            const parsed = new URL(candidate.trim());
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.toString();
            }
            return undefined;
        } catch {
            return undefined;
        }
    }
    /**
     * Derives the full `--mj-*` CSS stylesheet and token maps from an {@link ExtensionBrandProfile}.
     */
    public HydrateFromBrandProfile(profile: ExtensionBrandProfile): HydratedExtensionBrandTheme {
        const rawSeeds = SanitizeThemeSeeds(profile.ThemeSeeds) ?? MJ_DEFAULT_SEEDS;
        const sanitized: ThemeSeeds = {
            ...rawSeeds,
            fontFamily: EnsureFontFallbackStack(rawSeeds.fontFamily, 'sans'),
            fontFamilyMono: EnsureFontFallbackStack(rawSeeds.fontFamilyMono, 'mono'),
        };
        const derived = Derive(sanitized);
        const css = this.BuildExtensionStylesheet(profile.BrandSlug, derived);

        return {
            BrandSlug: profile.BrandSlug,
            BrandName: profile.BrandName,
            AssistantDisplayName: profile.AssistantDisplayName,
            Tagline: profile.Tagline,
            Derived: derived,
            StylesheetCss: css,
        };
    }

    /**
     * Hydrates a runtime `MJ: Brand Kits` override on top of a base {@link ExtensionBrandProfile}.
     */
    public HydrateRuntimeBrandKitOverride(
        baseProfile: ExtensionBrandProfile,
        runtimeBrandKit: {
            Name?: string;
            SeedsJson?: string | Record<string, unknown>;
        }
    ): HydratedExtensionBrandTheme {
        let parsedSeeds: unknown = runtimeBrandKit.SeedsJson;
        if (typeof parsedSeeds === 'string') {
            try {
                parsedSeeds = JSON.parse(parsedSeeds);
            } catch {
                parsedSeeds = null;
            }
        }

        const rawRuntimeSeeds: ThemeSeeds =
            SanitizeThemeSeeds(parsedSeeds) ??
            SanitizeThemeSeeds(baseProfile.ThemeSeeds) ??
            MJ_DEFAULT_SEEDS;
        const sanitizedRuntimeSeeds: ThemeSeeds = {
            ...rawRuntimeSeeds,
            fontFamily: EnsureFontFallbackStack(rawRuntimeSeeds.fontFamily, 'sans'),
            fontFamilyMono: EnsureFontFallbackStack(rawRuntimeSeeds.fontFamilyMono, 'mono'),
        };

        const derived = Derive(sanitizedRuntimeSeeds);
        const css = this.BuildExtensionStylesheet(baseProfile.BrandSlug, derived);

        return {
            BrandSlug: baseProfile.BrandSlug,
            BrandName: runtimeBrandKit.Name?.trim() || baseProfile.BrandName,
            AssistantDisplayName: baseProfile.AssistantDisplayName,
            Tagline: baseProfile.Tagline,
            Derived: derived,
            StylesheetCss: css,
        };
    }

    /**
     * Emits a complete extension stylesheet that includes both:
     * 1. The `@memberjunction/theme-engine` `EmitOverlayCss(brandSlug, derived)` primitive block
     * 2. `:root, :host` light & `[data-theme="dark"]` semantic `--mj-*` token definitions so
     *    standalone extension Side Panels and Shadow-DOM Coach-Marks work out-of-the-box.
     */
    public BuildExtensionStylesheet(brandSlug: string, derived: DerivedTheme): string {
        const overlayBlock = EmitOverlayCss(brandSlug, derived);
        const mergedLightVars: Record<string, string> = {
            ...derived.overlayVars,
            ...derived.tokens.light,
        };
        if (mergedLightVars['--mj-font-family'] && !mergedLightVars['--mj-font-family-base']) {
            mergedLightVars['--mj-font-family-base'] = mergedLightVars['--mj-font-family'];
        }
        const rootVars = Object.entries(mergedLightVars)
            .map(([k, v]) => `  ${k}: ${v};`)
            .join('\n');

        const darkVars = Object.entries(derived.tokens.dark)
            .map(([k, v]) => `  ${k}: ${v};`)
            .join('\n');

        return [
            `/* Generated brand theme stylesheet for "${brandSlug}" */`,
            overlayBlock.trim(),
            `:root, :host {\n  color-scheme: light dark;\n${rootVars}\n}`,
            `[data-theme="light"], :host([data-theme="light"]) {\n  color-scheme: light;\n${rootVars}\n}`,
            `[data-theme="dark"], :host([data-theme="dark"]) {\n  color-scheme: dark;\n${darkVars}\n}`,
        ].join('\n\n') + '\n';
    }

    /**
     * Injects or updates a `<style id="mj-extension-brand-theme">` element in a target `Document` or `ShadowRoot`.
     */
    public ApplyThemeToDocument(
        docOrShadow: Document | ShadowRoot,
        theme: HydratedExtensionBrandTheme
    ): HTMLStyleElement {
        const styleId = 'mj-extension-brand-theme';
        const existing = docOrShadow.getElementById
            ? (docOrShadow.getElementById(styleId) as HTMLStyleElement | null)
            : (docOrShadow.querySelector(`#${styleId}`) as HTMLStyleElement | null);

        if (existing) {
            existing.textContent = theme.StylesheetCss;
            return existing;
        }

        const ownerDoc = 'createElement' in docOrShadow ? docOrShadow : docOrShadow.ownerDocument;
        const styleEl = ownerDoc.createElement('style');
        styleEl.id = styleId;
        styleEl.setAttribute('data-mj-brand-slug', theme.BrandSlug);
        styleEl.textContent = theme.StylesheetCss;

        if ('head' in docOrShadow && docOrShadow.head) {
            docOrShadow.head.appendChild(styleEl);
        } else {
            docOrShadow.appendChild(styleEl);
        }

        if ('documentElement' in docOrShadow && docOrShadow.documentElement) {
            docOrShadow.documentElement.setAttribute('data-theme-overlay', theme.BrandSlug);
        }

        return styleEl;
    }
}
