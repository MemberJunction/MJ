import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
    BrandKitResolvedSnapshot,
    BrandKitResolver,
    derive,
    DerivedTheme,
    emitLogoOverlayCss,
    emitOverlayCss,
    ResolvedThemeWithBrandKit,
    ThemeBrandKitInput,
    ThemeEngine,
    ThemeLogos,
    ThemeSeeds
} from '@memberjunction/theme-engine';

/**
 * Defines a theme available in the application.
 * Built-in themes (light/dark) have no CssUrl.
 * Custom themes specify a BaseTheme to inherit from and a CssUrl with overrides.
 */
export interface ThemeDefinition {
    /** Unique identifier (e.g. 'light', 'dark', 'izzy-dark') */
    Id: string;
    /** Human-readable display name (e.g. 'Light', 'Dark', 'Izzy Dark') */
    Name: string;
    /** Which built-in theme this inherits from */
    BaseTheme: 'light' | 'dark';
    /** URL to the CSS file with token overrides (omit for built-in themes) */
    CssUrl?: string;
    /**
     * Derived --mj-* token overrides. Populated for brand themes emitted
     * from seeds; an alternative/companion to CssUrl for token-based application and
     * for feeding the Theme Builder preview without a round-trip through CSS.
     */
    Tokens?: Record<string, string>;
    /** Whether this is a built-in theme (light/dark) */
    IsBuiltIn: boolean;
    /** Optional description shown in theme picker */
    Description?: string;
    /** Optional preview swatch colors for a future theme picker UI */
    PreviewColors?: string[];
    /**
     * The theme {@link ThemeService.Initialize} applies when the user has no saved preference
     * (or the saved one is no longer registered). At most one registered theme should set it;
     * the first registered wins. Without one the default stays `'system'`. A single-brand host
     * registers its brand as the default instead of calling `SetTheme` on every login, which
     * fought `Initialize()`'s own resolution and wrote a preference the user never chose.
     *
     * Not the same axis as Theme Studio's org default (`MJ: Themes`.IsDefault): that one picks
     * the org BRAND OVERLAY, registered via {@link ThemeService.RegisterBrandTheme} into the
     * brand registry and layered under whatever base theme is active. This flag picks the BASE
     * (picker) theme and never looks at the brand registry, so the two compose: a picker-only
     * built-in default keeps the org overlay; a `CssUrl` default replaces it while selected, as
     * any explicitly selected custom theme does.
     */
    IsDefault?: boolean;
}

/**
 * Input for registering a brand theme resolved with an optional linked `MJ: Brand Kits` snapshot
 * via {@link ThemeEngine.ResolveThemeWithBrandKit}.
 */
export interface BrandThemeWithBrandKitInput {
    /** Theme record ID (also used as the `data-theme-overlay` attribute value). */
    Id: string;
    /** Human-readable display name of the theme. */
    Name: string;
    /** ThemeSeeds object or serialized Seeds JSON string. */
    Seeds: ThemeSeeds | string;
    /** Optional description of the theme. */
    Description?: string;
    /** Base theme mode hint (defaults to `'light'`). */
    BaseTheme?: 'light' | 'dark';
    /** Optional logo variant URLs and header geometry. */
    Logos?: ThemeLogos;
    /** Optional per-token `--mj-*` overrides layered above Brand Kit defaults. */
    Overrides?: Record<string, string> | string | null;
    /** Optional raw CSS appended to the overlay and auto-scoped to this theme. */
    CustomCss?: string | null;
    /** Optional `MJ: Brand Kits` ID linked to this theme. */
    BrandKitId?: string | null;
    /** Optional pinned `MJ: Brand Kit Versions` ID when rendering a version-pinned surface. */
    BrandKitVersionId?: string | null;
    /** Optional explicit BrandKitResolver override (defaults to the registered ThemeEngine resolver). */
    BrandKitResolver?: BrandKitResolver | null;
}

/**
 * Dark-mode semantic re-points matching `[data-theme="dark"]` in `_tokens.scss`.
 * Applied under `[data-theme-overlay="<id>"][data-theme="dark"]` when a Brand Kit sets
 * mode-agnostic semantic brand overrides so dark mode stays WCAG-accessible.
 */
const BRAND_KIT_DARK_MODE_REPOINTS: ReadonlyArray<readonly [string, string]> = [
    ['--mj-brand-primary', 'var(--mj-color-brand-400)'],
    ['--mj-brand-accent', 'var(--mj-color-accent-300)'],
    ['--mj-brand-tertiary', 'var(--mj-color-tertiary-400)'],
];

/**
 * Setting key for theme preference in MJ: User Settings entity
 */
const THEME_SETTING_KEY = 'Explorer.Theme';

/**
 * localStorage key the inline theme-preload script reads on first paint
 * (before Angular boots) to apply the correct theme without flashing.
 *
 * The value is the **base theme** ('dark' or 'light'), NOT the full theme
 * preference (which can be 'system' or a custom theme ID like 'izzy-dark').
 * The preload script needs an unambiguous answer: should I set
 * data-theme="dark" or not? Storing the base theme is the simplest
 * contract: the script does `if (value === 'dark') setAttribute(...)`.
 *
 * Mirrored by ThemeService whenever the applied base theme changes,
 * cleared on logout via Reset().
 */
const PRELOAD_BASE_THEME_KEY = 'mj-theme';

/**
 * localStorage key holding the active org **brand overlay** id, mirrored so the
 * inline pre-paint script can restore `data-theme-overlay` on first paint (the org
 * brand persists across the user's light/dark choice AND across logout). The overlay
 * CSS itself is a session-scoped Blob re-emitted at login bootstrap; the CSS text is
 * persisted beside it under {@link PRELOAD_OVERLAY_CSS_KEY} so
 * {@link ThemeService.RestorePersistedBrandOverlay} can put it back before first paint.
 */
export const PRELOAD_OVERLAY_KEY = 'mj-theme-overlay';

/**
 * localStorage key: the active org brand overlay's emitted CSS, as JSON `{ id, css }`.
 * The overlay stylesheet is a Blob URL that does not survive a reload, so without this
 * the loading screen and the sign-in page painted MJ's default tokens until bootstrap
 * re-emitted the overlay at the end of workspace init. Only honored when `id` matches
 * {@link PRELOAD_OVERLAY_KEY}; bootstrap's real `<link>` replaces the preloaded `<style>`.
 */
export const PRELOAD_OVERLAY_CSS_KEY = 'mj-theme-overlay-css';

/** Attribute on the `<style>` that carries a restored overlay until bootstrap loads the real one. */
export const PRELOAD_STYLE_ATTR = 'data-mj-brand-overlay-preload';

/**
 * localStorage key: the page background the applied theme resolved to, as JSON
 * `{ bg, scheme, overlay }` ({@link PrePaintPageEntry}). A production build inlines only the
 * critical CSS before the bundle's stylesheet loads, and that subset drops the
 * `[data-theme="dark"]` override of `--mj-bg-page`, so the first frame painted the light page
 * for dark-mode users. The head pre-paint script ({@link PAGE_BACKGROUND_PREPAINT_SCRIPT}) sets
 * this value inline on `<html>` before first paint; the service removes it once the real
 * stylesheet is in place.
 */
export const PRELOAD_PAGE_KEY = 'mj-theme-page';

/** Attribute the pre-paint script sets on `<html>` while its inline page background is in place. */
export const PREPAINT_PAGE_ATTR = 'data-mj-prepaint-page';

/** What {@link PRELOAD_PAGE_KEY} holds. */
export interface PrePaintPageEntry {
    /** The resolved `--mj-bg-page` value. */
    bg: string;  // case-violation-ok-legacy-back-compat: read by the dependency-free pre-paint script, which carries no types and cannot share a renamed member
    /** The base theme it was resolved under. */
    scheme: 'light' | 'dark';  // case-violation-ok-legacy-back-compat: read by the dependency-free pre-paint script, which carries no types and cannot share a renamed member
    /** The brand overlay id it was resolved under, or null. */
    overlay: string | null;  // case-violation-ok-legacy-back-compat: read by the dependency-free pre-paint script, which carries no types and cannot share a renamed member
}

/** User-settings key: JSON array of the user's starred (favorited) brand theme ids. */
const STARRED_THEMES_KEY = 'Explorer.StarredThemes';

/** User-settings key: the brand theme id the user last applied (restored over org default). */
const SELECTED_BRAND_KEY = 'Explorer.SelectedBrandTheme';

/**
 * Built-in light theme definition
 */
const LIGHT_THEME: ThemeDefinition = {
    Id: 'light',
    Name: 'Light',
    BaseTheme: 'light',
    IsBuiltIn: true,
    Description: 'Default light theme'
};

/**
 * Built-in dark theme definition
 */
const DARK_THEME: ThemeDefinition = {
    Id: 'dark',
    Name: 'Dark',
    BaseTheme: 'dark',
    IsBuiltIn: true,
    Description: 'Default dark theme'
};

/**
 * Service to manage application themes with pluggable custom theme support.
 *
 * Built-in themes (light/dark) work identically to before. Custom themes
 * inherit from a base theme and overlay additional CSS token overrides via
 * a dynamically loaded stylesheet.
 *
 * CSS resolution for custom themes (e.g. "Izzy Dark" extending dark):
 * 1. `:root` light defaults (from _tokens.scss in this package)
 * 2. `[data-theme="dark"]` dark overrides (from _tokens.scss in this package)
 * 3. `[data-theme-overlay="izzy-dark"]` custom overrides (loaded dynamically)
 *
 * Follows the DeveloperModeService pattern:
 * - Settings persisted via UserInfoEngine
 * - BehaviorSubject for reactive state
 * - Initialize after login, Reset on logout
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
    private _preference$ = new BehaviorSubject<string>('system');
    private _appliedTheme$ = new BehaviorSubject<string>('light');
    /**
     * The active org brand overlay id, applied independently of the user's light/dark
     * choice and preserved across Reset()/logout.
     */
    private _brandOverlayId: string | null = null;
    /** The user's starred (favorited) brand theme ids, reactive for menus/badges. */
    private _starred$ = new BehaviorSubject<string[]>([]);
    /** Emits when the set of saved themes changes (create/rename/delete/duplicate/default)
     *  so open dashboards (Theme Studio, Manage Themes) refresh without a page reload. */
    private _themesChanged$ = new Subject<void>();
    private _initialized = false;
    private systemMediaQuery: MediaQueryList | null = null;
    private boundSystemThemeHandler: (() => void) | null = null;

    /** Registry of USER-SELECTABLE themes (shown in the theme picker), seeded with light + dark. */
    private themeRegistry = new Map<string, ThemeDefinition>([
        ['light', LIGHT_THEME],
        ['dark', DARK_THEME]
    ]);

    /**
     * Registry of ORG BRAND overlays (from RegisterBrandTheme). Kept separate from
     * themeRegistry so brand overlays do NOT appear in the user's light/dark theme
     * picker — the org brand is applied independently of the user's mode (decision #1).
     */
    /**
     * Theme ids in the order they were FIRST registered with {@link ThemeDefinition.IsDefault}.
     * Kept apart from the registry because a Map keeps an id's original slot on replace: the
     * seeded 'light'/'dark' entries would otherwise outrank any custom theme flagged earlier.
     */
    private defaultCandidates: string[] = [];

    private brandRegistry = new Map<string, ThemeDefinition>();

    /** Cache of loaded <link> elements by theme ID to avoid re-downloading */
    private loadedCssLinks = new Map<string, HTMLLinkElement>();

    /** Session-scoped Blob object URLs for brand overlays, keyed by theme ID (for revocation on re-register). */
    private brandBlobUrls = new Map<string, string>();

    /** The emitted overlay CSS per brand theme id — what gets persisted for first paint. */
    private brandCss = new Map<string, string>();

    /**
     * An overlay id restored from localStorage by {@link RestorePersistedBrandOverlay} that
     * bootstrap has not yet confirmed ({@link ApplyBrandOverlay}) or cleared
     * ({@link ClearBrandOverlay}). Tracked here rather than inferred from the presence of the
     * preload `<style>`, so a third party touching that element cannot change the service's
     * answer, and "bootstrap has not run yet" is a state of its own.
     */
    private pendingOverlayId: string | null = null;

    /**
     * Observable for user's theme preference (theme ID or 'system')
     */
    public get Preference$(): Observable<string> {
        return this._preference$.asObservable();
    }

    /**
     * Observable for the actually applied theme (resolved theme ID)
     */
    public get AppliedTheme$(): Observable<string> {
        return this._appliedTheme$.asObservable();
    }

    /**
     * Current theme preference (synchronous access)
     */
    public get Preference(): string {
        return this._preference$.value;
    }

    /**
     * Currently applied theme ID (synchronous access)
     */
    public get AppliedTheme(): string {
        return this._appliedTheme$.value;
    }

    /**
     * Whether the service has been initialized
     */
    public get IsInitialized(): boolean {
        return this._initialized;
    }

    /**
     * All registered themes, for UI consumption (e.g. theme picker menus)
     */
    public get AvailableThemes(): ThemeDefinition[] {
        return Array.from(this.themeRegistry.values());
    }

    /**
     * Look up a theme definition by ID.
     * Returns undefined if the theme ID is not registered.
     */
    public GetThemeDefinition(id: string): ThemeDefinition | undefined {
        return this.themeRegistry.get(id);
    }

    // ========================================
    // THEME REGISTRATION
    // ========================================

    /**
     * Register a custom theme. If a theme with the same ID already exists,
     * it is replaced (allowing override of built-in themes if desired).
     */
    public RegisterTheme(theme: ThemeDefinition): void {
        this.themeRegistry.set(theme.Id, theme);
        const at = this.defaultCandidates.indexOf(theme.Id);
        if (theme.IsDefault && at === -1) {
            this.defaultCandidates.push(theme.Id);
        } else if (!theme.IsDefault && at !== -1) {
            this.defaultCandidates.splice(at, 1);
        }
    }

    /**
     * Register multiple custom themes at once.
     */
    public RegisterThemes(themes: ThemeDefinition[]): void {
        for (const theme of themes) {
            this.RegisterTheme(theme);
        }
    }

    /**
     * Register a brand theme from its seeds.
     *
     * Derives the full --mj-* token contract with @memberjunction/theme-engine, emits
     * the `[data-theme-overlay="<id>"]` CSS, and publishes it as a session-scoped Blob
     * URL that plugs into the existing CssUrl overlay path — so brand themes apply
     * through the same machinery as file-based custom themes. Returns the derived
     * theme so callers can surface the a11y contrast report / previews.
     *
     * The emitted overlay overrides only the primitive ramps (plus viz/shadow/font/
     * radius); every semantic token and the `[data-theme="dark"]` block reference those
     * primitives, so both light and dark re-point automatically off one block.
     *
     * @param params.seeds ThemeSeeds object or the entity's Seeds JSON string.
     */
    public RegisterBrandTheme(params: {
        id: string;
        name: string;
        seeds: ThemeSeeds | string;
        description?: string;
        baseTheme?: 'light' | 'dark';
        /** Optional logo variant URLs + geometry, emitted as --mj-logo-*. */
        logos?: ThemeLogos;
        /** Advanced: per-token overrides (JSON map or object) merged over the derived vars. */
        overrides?: Record<string, string> | string | null;
        /** Advanced: raw CSS appended to the overlay, auto-scoped to this theme. */
        customCss?: string | null;
    }): DerivedTheme {
        const seeds = typeof params.seeds === 'string' ? (JSON.parse(params.seeds) as ThemeSeeds) : params.seeds;
        const derived = derive(seeds);
        const overrides = this.parseOverrides(params.overrides);
        // One Blob carries the whole brand: color/shape/font overlay (+ advanced layer) + logo tokens.
        const css = emitOverlayCss(params.id, derived, { overrides, customCss: params.customCss })
            + (params.logos ? emitLogoOverlayCss(params.id, params.logos) : '');

        this.registerBrandOverlayEntry(
            params.id,
            params.name,
            params.baseTheme ?? 'light',
            params.description,
            derived,
            css,
        );

        return derived;
    }

    /**
     * Resolve and register a brand theme using {@link ThemeEngine.ResolveThemeWithBrandKit}.
     *
     * When `BrandKitId` is set and a Brand Kit resolver is registered (or supplied in `params`),
     * Brand Kit palette, typography, shape, density, and logo overrides are merged deterministically
     * beneath any explicit theme `Overrides` and logo URLs. When no `BrandKitId` is set — or if
     * Brand Kit resolution fails — falls back cleanly to pure seed derivation without throwing.
     *
     * Preserves light/dark mode switching by re-pointing Brand Kit-sourced semantic brand colors
     * (`--mj-brand-primary`, `--mj-brand-accent`, `--mj-brand-tertiary`) to their OKLCH dark-mode
     * ramp primitives under `[data-theme-overlay="<id>"][data-theme="dark"]` unless the theme author
     * explicitly overrode those tokens.
     */
    public async RegisterBrandThemeWithBrandKit(
        params: BrandThemeWithBrandKitInput,
    ): Promise<ResolvedThemeWithBrandKit> {
        const themeInput: ThemeBrandKitInput = {
            ID: params.Id,
            Name: params.Name,
            Seeds: params.Seeds,
            Overrides: params.Overrides ?? null,
            CustomCSS: params.CustomCss ?? null,
            BrandKitID: params.BrandKitId ?? null,
            LightMarkURL: params.Logos?.lightMarkURL ?? null,
            DarkMarkURL: params.Logos?.darkMarkURL ?? null,
            WordmarkURL: params.Logos?.wordmarkURL ?? null,
            MonochromeURL: params.Logos?.monochromeURL ?? null,
        };

        const resolved = await this.resolveThemeWithBrandKitSafe(themeInput, params);
        const explicitOverrides = this.parseOverrides(params.Overrides);
        const css = resolved.overlayCss
            + this.buildBrandKitLogoGeometryCss(params.Id, params.Logos)
            + this.buildBrandKitDarkModePatchCss(params.Id, resolved.brandKitOverrides, explicitOverrides);

        this.registerBrandOverlayEntry(
            params.Id,
            params.Name,
            params.BaseTheme ?? 'light',
            params.Description,
            resolved.derived,
            css,
        );

        return {
            ...resolved,
            overlayCss: css,
        };
    }

    /**
     * Runs `ThemeEngine.ResolveThemeWithBrandKit`, falling back to pure seed derivation when a
     * Brand Kit resolver throws — or, in unpinned follow-latest mode, when the resolved Brand Kit
     * or owning Brand is no longer `Active` — so deactivated kits never overwrite the workspace theme.
     */
    private async resolveThemeWithBrandKitSafe(
        themeInput: ThemeBrandKitInput,
        params: BrandThemeWithBrandKitInput,
    ): Promise<ResolvedThemeWithBrandKit> {
        const effectiveResolver = this.resolveEffectiveBrandKitResolver(params);
        try {
            return await ThemeEngine.ResolveThemeWithBrandKit(themeInput, {
                brandKitResolver: effectiveResolver,
                brandKitVersionId: params.BrandKitVersionId,
                overlayId: params.Id,
            });
        } catch (error) {
            console.warn(
                `RegisterBrandThemeWithBrandKit: Brand Kit resolution failed for theme "${params.Id}", falling back to theme seeds:`,
                error,
            );
            return ThemeEngine.ResolveThemeWithBrandKit(themeInput, {
                brandKitResolver: null,
                overlayId: params.Id,
            });
        }
    }

    /**
     * Wraps the effective `BrandKitResolver` for unpinned (follow-latest) theme resolutions so any
     * snapshot whose `BrandKit` or owning `Brand` has `Status !== 'Active'` resolves to `null`.
     */
    private resolveEffectiveBrandKitResolver(params: BrandThemeWithBrandKitInput): BrandKitResolver | null {
        const baseResolver = params.BrandKitResolver === undefined
            ? ThemeEngine.GetBrandKitResolver()
            : params.BrandKitResolver;
        if (!baseResolver) {
            return null;
        }
        const pinnedVersionId = params.BrandKitVersionId?.trim() ?? '';
        if (pinnedVersionId.length > 0) {
            return baseResolver;
        }
        return {
            ResolveBrandKit: async (opts) => {
                const snapshot = await baseResolver.ResolveBrandKit(opts);
                return ThemeService.isActiveBrandKitSnapshot(snapshot) ? snapshot : null;
            },
        };
    }

    private static isActiveBrandKitSnapshot(snapshot: BrandKitResolvedSnapshot | null): boolean {
        if (!snapshot) {
            return false;
        }
        const withStatus = snapshot as BrandKitResolvedSnapshot & {
            BrandKit?: { Status?: string | null };
            Brand?: { Status?: string | null } | null;
        };
        if (typeof withStatus.BrandKit?.Status === 'string' && withStatus.BrandKit.Status !== 'Active') {
            return false;
        }
        if (typeof withStatus.Brand?.Status === 'string' && withStatus.Brand.Status !== 'Active') {
            return false;
        }
        return true;
    }

    /** Emits optional `--mj-logo-width`/`--mj-logo-height` tokens not carried by `ThemeBrandKitInput`. */
    private buildBrandKitLogoGeometryCss(overlayId: string, logos?: ThemeLogos): string {
        if (!logos) {
            return '';
        }
        const decls: string[] = [];
        if (typeof logos.width === 'number' && Number.isFinite(logos.width) && logos.width > 0) {
            decls.push(`  --mj-logo-width: ${Math.round(logos.width)}px;`);
        }
        if (typeof logos.height === 'number' && Number.isFinite(logos.height) && logos.height > 0) {
            decls.push(`  --mj-logo-height: ${Math.round(logos.height)}px;`);
        }
        if (decls.length === 0) {
            return '';
        }
        return `[data-theme-overlay="${overlayId}"] {\n${decls.join('\n')}\n}\n`;
    }

    /**
     * Preserves dark-mode contrast when Brand Kit semantic color overrides are emitted on
     * `[data-theme-overlay="<id>"]` (which otherwise ties and shadows `_tokens.scss`'s
     * `[data-theme="dark"]` block). Explicit theme overrides still win in both modes.
     */
    private buildBrandKitDarkModePatchCss(
        overlayId: string,
        brandKitOverrides: Record<string, string>,
        explicitOverrides?: Record<string, string>,
    ): string {
        const decls: string[] = [];
        for (const [token, darkRef] of BRAND_KIT_DARK_MODE_REPOINTS) {
            if (token in brandKitOverrides && !(explicitOverrides && token in explicitOverrides)) {
                decls.push(`  ${token}: ${darkRef};`);
            }
        }
        if (decls.length === 0) {
            return '';
        }
        return `[data-theme-overlay="${overlayId}"][data-theme="dark"] {\n${decls.join('\n')}\n}\n`;
    }

    /** Replaces any prior Blob URL / cached `<link>` and stores the brand overlay in `brandRegistry`. */
    private registerBrandOverlayEntry(
        id: string,
        name: string,
        baseTheme: 'light' | 'dark',
        description: string | undefined,
        derived: DerivedTheme,
        css: string,
    ): void {
        // Replace any prior Blob URL + cached <link> for this id so a re-registration
        // (e.g. live preview) loads the new CSS instead of re-enabling stale bytes.
        const priorUrl = this.brandBlobUrls.get(id);
        if (priorUrl) {
            URL.revokeObjectURL(priorUrl);
        }
        const cachedLink = this.loadedCssLinks.get(id);
        if (cachedLink) {
            cachedLink.remove();
            this.loadedCssLinks.delete(id);
        }

        const url = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
        this.brandBlobUrls.set(id, url);
        this.brandCss.set(id, css);

        // Register into the brand registry only — NOT themeRegistry — so the org brand
        // does not surface as a user-selectable option in the theme picker.
        this.brandRegistry.set(id, {
            Id: id,
            Name: name,
            BaseTheme: baseTheme,
            CssUrl: url,
            Tokens: derived.overlayVars,
            IsBuiltIn: false,
            Description: description,
            PreviewColors: [
                derived.tokens.light['--mj-brand-primary'],
                derived.tokens.light['--mj-brand-accent'],
                derived.tokens.light['--mj-brand-tertiary'],
            ],
        });
    }

    /** Normalize the advanced overrides input (JSON string, object, or null) to a non-empty token map. */
    private parseOverrides(input?: Record<string, string> | string | null): Record<string, string> | undefined {
        if (!input) {
            return undefined;
        }
        let raw: unknown = input;
        if (typeof input === 'string') {
            try {
                raw = JSON.parse(input);
            } catch {
                return undefined;
            }
        }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return undefined;
        }
        const clean: Record<string, string> = {};
        for (const [key, val] of Object.entries(raw)) {
            if (typeof val === 'string' && val.trim().length > 0) {
                clean[key] = val.trim();
            }
        }
        return Object.keys(clean).length > 0 ? clean : undefined;
    }

    /**
     * The active org brand overlay id, or null if none is applied.
     */
    public get BrandOverlayId(): string | null {
        return this._brandOverlayId;
    }

    /**
     * Apply an org brand overlay **independently of the user's light/dark mode.
     * The overlay layers under whatever base theme is
     * active and is re-asserted whenever the user toggles light/dark. Persists the id
     * to localStorage so the pre-paint script restores the attribute on next load.
     *
     * @param id id of a brand theme registered via {@link RegisterBrandTheme}.
     * @param options.persist pass `false` for session-only overlays backed by Blob URLs
     * (e.g. Theme Studio's draft workspace preview) — a Blob URL doesn't survive a
     * reload, so persisting its id would leave the pre-paint script pointing at a
     * dangling overlay and clobber the user's real persisted selection. Defaults true.
     */
    public async ApplyBrandOverlay(id: string, options?: { persist?: boolean }): Promise<void> {
        const def = this.brandRegistry.get(id);
        if (!def || !def.CssUrl) {
            // A failed brand bootstrap leaves the persisted overlay restored but never registered.
            // Re-applying that id (Theme Studio ending a workspace preview) restores it from
            // localStorage instead of leaving whatever was painted since.
            if (this.isPersistedOverlayId(id) && this.RestorePersistedBrandOverlay()) {
                return;
            }
            console.warn(`ApplyBrandOverlay: no registered brand theme "${id}" with CSS.`);
            return;
        }
        this._brandOverlayId = id;
        await this.loadThemeCss(def);
        // The real stylesheet carries the brand now; a restored preload (this id or a stale one) goes.
        this.removePreloadStyles();
        this.pendingOverlayId = null;
        document.documentElement.setAttribute('data-theme-overlay', id);
        if (options?.persist === false) {
            return;
        }
        try {
            window.localStorage.setItem(PRELOAD_OVERLAY_KEY, id);
            // The CSS is a few KB; skip the synchronous write when the stored entry already matches
            // (a re-apply of the same brand), so repeated applies cost nothing.
            const entry = JSON.stringify({ id, css: this.brandCss.get(id) ?? '' });
            if (window.localStorage.getItem(PRELOAD_OVERLAY_CSS_KEY) !== entry) {
                window.localStorage.setItem(PRELOAD_OVERLAY_CSS_KEY, entry);
            }
        } catch (e) {
            // non-fatal: a brief brand flash on next reload at worst
        }
        await this.persistPrePaintPage();
    }

    /** True when `id` is the overlay id persisted for the pre-paint scripts. */
    private isPersistedOverlayId(id: string): boolean {
        try {
            return window.localStorage.getItem(PRELOAD_OVERLAY_KEY) === id;
        } catch (e) {
            return false;
        }
    }

    /**
     * Put the persisted org brand overlay back BEFORE first paint, from localStorage alone —
     * no registry, no database. Call it from the earliest code that runs in the app (the
     * explorer-app constructor), so the sign-in page and the shell's loading screen paint
     * branded on a cold load instead of waiting for bootstrap to re-emit the overlay.
     *
     * Injects the persisted CSS as a `<style>` (bootstrap's real `<link>` replaces it), sets
     * `data-theme-overlay`, and records the id so {@link Initialize} does not strip the
     * attribute before bootstrap registers the brand. A CSS entry whose id no longer matches
     * the persisted overlay id is stale and is dropped. Returns whether anything was restored.
     */
    public RestorePersistedBrandOverlay(): boolean {
        let id: string | null = null;
        let entry: { id?: unknown; css?: unknown } | null = null;
        try {
            id = window.localStorage.getItem(PRELOAD_OVERLAY_KEY);
            const raw = window.localStorage.getItem(PRELOAD_OVERLAY_CSS_KEY);
            entry = raw ? (JSON.parse(raw) as { id?: unknown; css?: unknown }) : null;
        } catch (e) {
            return false;
        }
        if (!id || !entry) {
            return false;
        }
        if (entry.id !== id || typeof entry.css !== 'string') {
            try {
                window.localStorage.removeItem(PRELOAD_OVERLAY_CSS_KEY);
            } catch (e) {
                // non-fatal
            }
            return false;
        }
        const existing = this.findPreloadStyle(id);
        if (existing) {
            // A host's inline snippet already injected it. Re-append so it follows every
            // stylesheet that arrived after it (the app's own, above all): the overlay's
            // selectors tie the compiled :root tokens on specificity, so order decides.
            document.head.appendChild(existing);
        } else {
            const style = document.createElement('style');
            style.setAttribute(PRELOAD_STYLE_ATTR, id);
            style.textContent = entry.css;
            document.head.appendChild(style);
        }
        document.documentElement.setAttribute('data-theme-overlay', id);
        this._brandOverlayId = id;
        this.pendingOverlayId = id;
        return true;
    }

    /**
     * The restored preload `<style>` for this overlay id, if one is in the document (ours or the
     * host's inline snippet). An attribute walk rather than an interpolated selector: the id
     * comes from localStorage, and a quote or bracket in it would make `querySelector` throw —
     * from the explorer-app constructor.
     */
    private findPreloadStyle(id: string): HTMLStyleElement | null {
        const styles = document.head.querySelectorAll<HTMLStyleElement>(`style[${PRELOAD_STYLE_ATTR}]`);
        for (const el of Array.from(styles)) {
            if (el.getAttribute(PRELOAD_STYLE_ATTR) === id) {
                return el;
            }
        }
        return null;
    }

    /** Drop every restored preload `<style>` (a real stylesheet has taken over, or the brand was cleared). */
    private removePreloadStyles(): void {
        document.head.querySelectorAll(`style[${PRELOAD_STYLE_ATTR}]`).forEach((el) => el.remove());
    }

    /**
     * Remove the active org brand overlay (revert to the base MJ tokens).
     *
     * Scoped to the brand: only the brand's own `<link>` is disabled and the `data-theme-overlay`
     * attribute is dropped only when it still names that brand. Bootstrap calls this on every login
     * where the org has no active brand, right after `Initialize()` applied the user's theme, so a
     * blanket clear would switch off a user's custom theme on any install that never used Theme Studio.
     */
    public ClearBrandOverlay(): void {
        const brandId = this._brandOverlayId;
        this._brandOverlayId = null;
        this.pendingOverlayId = null;
        if (brandId !== null) {
            if (document.documentElement.getAttribute('data-theme-overlay') === brandId) {
                document.documentElement.removeAttribute('data-theme-overlay');
            }
            const brandLink = this.loadedCssLinks.get(brandId);
            if (brandLink) {
                brandLink.disabled = true;
            }
        }
        this.removePreloadStyles();
        try {
            window.localStorage.removeItem(PRELOAD_OVERLAY_KEY);
            window.localStorage.removeItem(PRELOAD_OVERLAY_CSS_KEY);
        } catch (e) {
            // non-fatal
        }
        void this.persistPrePaintPage();
    }

    // ========================================
    // PRE-PAINT PAGE BACKGROUND
    // ========================================

    /**
     * Records the page background the applied theme resolved to, for the head pre-paint script,
     * and drops the script's inline copy now that the real stylesheet paints the page.
     *
     * Waits for a stylesheet that is still loading (a production build loads the full stylesheet
     * after the critical subset): read before it applies, the computed value would be the critical
     * subset's light one, the very value this record exists to avoid.
     */
    private async persistPrePaintPage(): Promise<void> {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        await this.whenStylesheetsLoaded();
        this.clearPrePaintPage();
        const root = document.documentElement;
        const bg = getComputedStyle(root).getPropertyValue('--mj-bg-page').trim();
        if (!bg) return; // no stylesheet defines it (a host without MJ's tokens): nothing to record
        const entry: PrePaintPageEntry = {
            bg,
            scheme: root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
            overlay: root.getAttribute('data-theme-overlay'),
        };
        try {
            const value = JSON.stringify(entry);
            if (window.localStorage.getItem(PRELOAD_PAGE_KEY) !== value) {
                window.localStorage.setItem(PRELOAD_PAGE_KEY, value);
            }
        } catch (e) {
            // non-fatal: the next cold load paints the critical CSS's background for a frame
        }
    }

    /** Removes the inline page background the head pre-paint script set on `<html>`, if any. */
    private clearPrePaintPage(): void {
        const root = document.documentElement;
        if (!root.hasAttribute(PREPAINT_PAGE_ATTR)) return;
        root.style.removeProperty('--mj-bg-page');
        root.style.removeProperty('background-color');
        root.style.removeProperty('color-scheme');
        root.removeAttribute(PREPAINT_PAGE_ATTR);
    }

    /**
     * Resolves once no stylesheet link is still loading. A deferred stylesheet (critical-CSS
     * inlining emits `media="print"` with an onload that switches it to `all`) counts as loading
     * until that switch.
     */
    private whenStylesheetsLoaded(): Promise<void> {
        const pending = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][media="print"][onload]'));
        if (pending.length === 0) return Promise.resolve();
        return Promise.all(pending.map((link) => new Promise<void>((resolve) => {
            const done = (): void => resolve();
            link.addEventListener('load', done, { once: true });
            link.addEventListener('error', done, { once: true });
            // A load that already fired switched media to `all`, which the selector excluded;
            // a safety timeout covers a link that never reports.
            setTimeout(done, 5000);
        }))).then(() => undefined);
    }

    // ========================================
    // LIFECYCLE
    // ========================================

    /**
     * Initialize the theme service.
     * Call after login when UserInfoEngine is available.
     */
    public async Initialize(): Promise<void> {
        if (this._initialized) {
            return;
        }

        this.setupSystemThemeListener();

        this._starred$.next(this.loadStarredIds());

        // A saved preference wins; without one the host's default theme (IsDefault), else 'system'.
        const savedPreference = await this.loadSetting();
        const preference = savedPreference ?? this.DefaultPreference;
        this._preference$.next(preference);

        const resolvedThemeId = this.resolveTheme(preference);
        await this.applyTheme(resolvedThemeId);

        this._initialized = true;
    }

    /**
     * What {@link Initialize} applies when nothing is saved: the first theme REGISTERED with
     * {@link ThemeDefinition.IsDefault} (registration order, not registry slot order — re-registering
     * a built-in slot with the flag does not jump the queue), else `'system'`. Public so a picker
     * can mark the default.
     */
    public get DefaultPreference(): string {
        for (const id of this.defaultCandidates) {
            if (this.themeRegistry.get(id)?.IsDefault) {
                return id;
            }
        }
        return 'system';
    }

    /**
     * Set the theme preference and apply it.
     * @param preference - A registered theme ID or 'system'
     */
    public async SetTheme(preference: string): Promise<void> {
        if (preference === this._preference$.value) {
            return;
        }

        this._preference$.next(preference);

        const resolvedThemeId = this.resolveTheme(preference);
        await this.applyTheme(resolvedThemeId);

        await this.saveSetting(preference);
    }

    /**
     * Reset the service (call on logout)
     */
    public Reset(): void {
        if (this.systemMediaQuery && this.boundSystemThemeHandler) {
            this.systemMediaQuery.removeEventListener('change', this.boundSystemThemeHandler);
        }
        this.systemMediaQuery = null;
        this.boundSystemThemeHandler = null;

        // "Nothing chosen" is the host's default, not literally 'system': a reader of Preference in
        // the logged-out window (a sign-in page toggle) should see the same answer Initialize() will.
        this._preference$.next(this.DefaultPreference);
        this._appliedTheme$.next('light');
        this._initialized = false;

        // Remove the base-theme attribute only. We deliberately KEEP the org brand
        // overlay (data-theme-overlay + its CSS + _brandOverlayId) so the brand
        // survives logout and stays on the login screen.
        // The overlay is re-emitted at the next login bootstrap.
        document.documentElement.removeAttribute('data-theme');

        // NOTE: we deliberately do NOT clear PRELOAD_BASE_THEME_KEY here.
        // The unified theme key ('mj-theme') is the single source of truth
        // shared with the login-screen toggle and the inline pre-paint script.
        // Clearing it on logout would force the login screen back to OS
        // default and cause a theme flash for the post-logout/pre-login
        // window. The auth provider's clearClientCaches() preserves it for
        // exactly this reason (see preservedLocalStorageKeys).

        // Disable custom CSS links EXCEPT the active org brand overlay, which must
        // survive logout so the brand persists on the login screen.
        this.disableAllCustomCss(this._brandOverlayId);
    }

    // ========================================
    // THEME APPLICATION
    // ========================================

    /**
     * Apply a resolved theme ID to the DOM.
     * Sets `data-theme` based on BaseTheme and `data-theme-overlay` for custom themes.
     * Loads custom CSS if needed, disables previous custom CSS.
     */
    private async applyTheme(themeId: string): Promise<void> {
        const themeDef = this.themeRegistry.get(themeId);

        // Fall back to 'light' if the theme ID isn't recognized
        if (!themeDef) {
            this.applyBuiltInTheme('light');
            this._appliedTheme$.next('light');
            return;
        }

        // Set the base theme attribute (drives existing [data-theme="dark"] selectors)
        this.applyBaseThemeAttribute(themeDef.BaseTheme);

        if (themeDef.IsBuiltIn) {
            // Built-in (light/dark): the user's mode changes, but the org brand overlay
            // stays layered under it. Re-assert the brand overlay if one is active;
            // otherwise clear any overlay.
            if (this._brandOverlayId) {
                const brandDef = this.brandRegistry.get(this._brandOverlayId);
                if (brandDef?.CssUrl) {
                    await this.loadThemeCss(brandDef);
                    document.documentElement.setAttribute('data-theme-overlay', this._brandOverlayId);
                } else if (this.pendingOverlayId === this._brandOverlayId) {
                    // Restored from localStorage and not yet confirmed or cleared by bootstrap: keep
                    // the attribute so the preloaded CSS stays matched until the real overlay lands.
                    document.documentElement.setAttribute('data-theme-overlay', this._brandOverlayId);
                    this.disableAllCustomCss();
                } else {
                    document.documentElement.removeAttribute('data-theme-overlay');
                    this.disableAllCustomCss();
                }
            } else {
                document.documentElement.removeAttribute('data-theme-overlay');
                this.disableAllCustomCss();
            }
        } else if (themeDef.CssUrl) {
            // Explicit custom theme selected — its overlay overrides any brand overlay.
            await this.loadThemeCss(themeDef);
            document.documentElement.setAttribute('data-theme-overlay', themeDef.Id);
        }

        this._appliedTheme$.next(themeId);
        await this.persistPrePaintPage();
    }

    /**
     * Apply the base theme attribute to <html>.
     * 'dark' sets data-theme="dark"; 'light' removes it (matching existing convention).
     *
     * Also mirrors the base theme to localStorage under PRELOAD_BASE_THEME_KEY
     * so the inline pre-bootstrap theme-preload script in index.html can apply
     * the correct theme on first paint of the next page load — eliminating
     * the brief light-mode flash dark-mode users would otherwise see.
     */
    private applyBaseThemeAttribute(baseTheme: 'light' | 'dark'): void {
        if (baseTheme === 'dark') {
            document.documentElement.setAttribute('data-theme', 'dark');
        } else {
            document.documentElement.removeAttribute('data-theme');
        }
        try {
            window.localStorage.setItem(PRELOAD_BASE_THEME_KEY, baseTheme);
        } catch (e) {
            // localStorage exceptions (private mode, quota) are non-fatal here —
            // the app still works, the user just may see a brief theme flash on
            // their next reload.
        }
    }

    /**
     * Shorthand for built-in theme application (no custom CSS)
     */
    private applyBuiltInTheme(baseTheme: 'light' | 'dark'): void {
        this.applyBaseThemeAttribute(baseTheme);
        document.documentElement.removeAttribute('data-theme-overlay');
        this.disableAllCustomCss();
    }

    // ========================================
    // DYNAMIC CSS LOADING
    // ========================================

    /**
     * Load (or re-enable) a custom theme's CSS file.
     * Injects a <link> element into <head> with a data-mj-theme attribute.
     * Caches the link element to avoid re-downloading on theme switches.
     * Returns a Promise that resolves once the stylesheet is loaded.
     */
    private loadThemeCss(theme: ThemeDefinition): Promise<void> {
        if (!theme.CssUrl) {
            return Promise.resolve();
        }

        // Disable all other custom CSS first
        this.disableAllCustomCss();

        // Check cache — if already loaded, just re-enable
        const existingLink = this.loadedCssLinks.get(theme.Id);
        if (existingLink) {
            existingLink.disabled = false;
            return Promise.resolve();
        }

        // Create and inject new <link> element
        return new Promise<void>((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = theme.CssUrl!;
            link.setAttribute('data-mj-theme', theme.Id);

            link.onload = () => resolve();
            link.onerror = () => {
                console.warn(`Failed to load theme CSS: ${theme.CssUrl}`);
                // Still resolve so the theme switch isn't blocked
                resolve();
            };

            document.head.appendChild(link);
            this.loadedCssLinks.set(theme.Id, link);
        });
    }

    /**
     * Disable (not remove) custom theme CSS <link> elements.
     * Disabling rather than removing avoids re-downloading when switching back.
     * @param keepId optional theme id to leave enabled (e.g. the active brand overlay).
     */
    private disableAllCustomCss(keepId?: string | null): void {
        for (const [id, link] of this.loadedCssLinks.entries()) {
            if (keepId && id === keepId) {
                continue;
            }
            link.disabled = true;
        }
    }

    // ========================================
    // THEME RESOLUTION
    // ========================================

    /**
     * Resolve a preference string to an actual theme ID.
     * 'system' resolves to 'light' or 'dark' based on OS preference.
     * Unrecognized IDs fall back to 'light'.
     */
    private resolveTheme(preference: string): string {
        if (preference === 'system') {
            return this.getSystemTheme();
        }

        // If the preference is a registered theme, use it directly
        if (this.themeRegistry.has(preference)) {
            return preference;
        }

        // Unrecognized theme ID — fall back to light
        return 'light';
    }

    /**
     * Get system theme preference from OS
     */
    private getSystemTheme(): 'light' | 'dark' {
        if (typeof window === 'undefined') {
            return 'light';
        }
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    /**
     * Setup listener for system theme changes
     */
    private setupSystemThemeListener(): void {
        if (typeof window === 'undefined') {
            return;
        }

        this.systemMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        this.boundSystemThemeHandler = () => this.onSystemThemeChange();
        this.systemMediaQuery.addEventListener('change', this.boundSystemThemeHandler);
    }

    /**
     * Handle system theme change (only applies if in 'system' mode)
     */
    private async onSystemThemeChange(): Promise<void> {
        if (this._preference$.value === 'system') {
            const newThemeId = this.getSystemTheme();
            await this.applyTheme(newThemeId);
        }
    }

    // ========================================
    // STARRED (FAVORITE) BRAND THEMES
    // ========================================

    /** Reactive list of the user's starred brand theme ids. */
    public get Starred$(): Observable<string[]> {
        return this._starred$.asObservable();
    }

    /** Emits after any saved-theme mutation so open dashboards can refresh their lists. */
    public get ThemesChanged$(): Observable<void> {
        return this._themesChanged$.asObservable();
    }

    /** Broadcast that the set of saved themes changed (create/rename/delete/duplicate/default). */
    public NotifyThemesChanged(): void {
        this._themesChanged$.next();
    }

    /** The user's starred brand theme ids (synchronous). */
    public GetStarredThemeIds(): string[] {
        return this._starred$.value;
    }

    /** Whether a theme id is starred by the user. */
    public IsStarred(id: string): boolean {
        return this._starred$.value.includes(id);
    }

    /**
     * Toggle a theme's starred state and persist to User Settings.
     * @returns the new starred state (true = now starred).
     */
    public async ToggleStar(id: string): Promise<boolean> {
        const set = new Set(this._starred$.value);
        const nowStarred = !set.has(id);
        if (nowStarred) {
            set.add(id);
        } else {
            set.delete(id);
        }
        const ids = Array.from(set);
        this._starred$.next(ids);
        try {
            await UserInfoEngine.Instance.SetSetting(STARRED_THEMES_KEY, JSON.stringify(ids));
        } catch (error) {
            console.warn('Failed to save starred themes:', error);
        }
        return nowStarred;
    }

    private loadStarredIds(): string[] {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(STARRED_THEMES_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
        } catch {
            return [];
        }
    }

    /** The brand theme the user last applied (or null to follow the org default). */
    public GetSelectedBrandThemeId(): string | null {
        try {
            return UserInfoEngine.Instance.GetSetting(SELECTED_BRAND_KEY) || null;
        } catch {
            return null;
        }
    }

    /** Persist (or clear, with null) the user's chosen brand theme so login restores it. */
    public async SetSelectedBrandTheme(id: string | null): Promise<void> {
        try {
            await UserInfoEngine.Instance.SetSetting(SELECTED_BRAND_KEY, id ?? '');
        } catch (error) {
            console.warn('Failed to save selected brand theme:', error);
        }
    }

    // ========================================
    // PERSISTENCE
    // ========================================

    /**
     * The user's saved preference ('system' or a registered theme ID), or `null` when there is
     * none to honor — nothing saved, a saved theme that is no longer registered, or a failed
     * read. The caller decides what `null` means (see {@link DefaultPreference}).
     */
    private async loadSetting(): Promise<string | null> {
        try {
            const engine = UserInfoEngine.Instance;
            const settingValue = engine.GetSetting(THEME_SETTING_KEY);

            if (!settingValue) {
                return null;
            }

            // Accept 'system' or any registered theme ID
            if (settingValue === 'system' || this.themeRegistry.has(settingValue)) {
                return settingValue;
            }

            // Saved theme no longer registered — nothing to honor
            return null;
        } catch (error) {
            console.warn('Failed to load theme setting:', error);
            return null;
        }
    }

    /**
     * Save theme preference to User Settings
     */
    private async saveSetting(preference: string): Promise<void> {
        try {
            const engine = UserInfoEngine.Instance;
            await engine.SetSetting(THEME_SETTING_KEY, preference);
        } catch (error) {
            console.warn('Failed to save theme setting:', error);
        }
    }
}
