/**
 * @fileoverview Strongly-typed JSON AST models for MJ Pages.
 *
 * These mirror the JSONType sources in `metadata/entities/JSONType-interfaces/IPagesJsonTypes.ts`
 * and `IBrandKitJsonTypes.ts`, but replace every open-ended `unknown` payload with the structured
 * {@link PageJsonValue} union so every consumer (SSR renderer, editor widgets, server actions)
 * works with an exhaustively typed tree. This package has ZERO runtime dependencies, so it cannot
 * import the generated entity types; the shapes are kept structurally compatible instead.
 *
 * @module @memberjunction/public-pages-core
 */

/** JSON primitive allowed anywhere inside a page specification. */
export type PageJsonPrimitive = string | number | boolean | null;

/** JSON array allowed anywhere inside a page specification. */
export type PageJsonArray = PageJsonValue[];

/** JSON object allowed anywhere inside a page specification. */
export interface PageJsonObject {
    [key: string]: PageJsonValue;
}

/** Any JSON value allowed inside a page specification. */
export type PageJsonValue = PageJsonPrimitive | PageJsonArray | PageJsonObject;

/** `PageDomain.Configuration` redirect rule. */
export interface IPageDomainRedirect {
    /** Request path (exact match, leading slash) that triggers the redirect. */
    FromPath: string;
    /** Absolute `https://`/`http://` URL or site-relative path the visitor is sent to. */
    ToURL: string;
    /** Redirect status. Defaults to `301`. */
    StatusCode?: 301 | 302;
}

/** `PageDomain.Configuration` — TLS/CDN provider metadata, redirects, and custom headers. */
export interface IPageDomainConfiguration {
    /** External SSL/custom-hostname provider record ID. */
    ProviderHostnameID?: string;
    /** Optional apex-to-www or legacy path redirect map. */
    Redirects?: IPageDomainRedirect[];
    /** Custom HTTP response headers applied to all pages on this domain. */
    ResponseHeaders?: Record<string, string>;
    /** Optional default favicon URL override for the domain. */
    FaviconURL?: string;
    /** Extensible domain settings. */
    Custom?: PageJsonObject;
}

/** Jurisdiction-aware tracking consent mode on `Page.Configuration`. */
export type PageConsentMode = 'jurisdiction_auto' | 'require_opt_in' | 'opt_out' | 'functional_only';

/** One navigation link in `Page.Configuration.Navigation`. */
export interface IPageNavigationLink {
    Label: string;
    Href: string;
    External?: boolean;
}

/** Navigation chrome configuration for microsites or multi-page trees. */
export interface IPageNavigationConfiguration {
    ShowHeader?: boolean;
    ShowFooter?: boolean;
    ShowBreadcrumbs?: boolean;
    Links?: IPageNavigationLink[];
}

/** `Page.Configuration` — tracking/beacon policy, consent mode, navigation chrome, and page options. */
export interface IPageConfiguration {
    /** Whether the lightweight `<mj-pages-beacon>` script is automatically injected. */
    EnableBeacon?: boolean;
    /** Jurisdiction-aware tracking consent mode. */
    ConsentMode?: PageConsentMode;
    /** Allowlist of first-party cookie names permitted for attribution capture. */
    CookieCaptureAllowlist?: string[];
    /** Optional navigation bar / footer chrome configuration. */
    Navigation?: IPageNavigationConfiguration;
    /** Optional custom `<head>` canonical URL override. */
    CanonicalURL?: string;
    /** Extensible page settings. */
    Custom?: PageJsonObject;
}

/** Single extensible component block inside `PageVersion.SpecJSON`. */
export interface IPageBlock {
    /** Stable block identifier within the page (targeted by split-test variant overrides). */
    ID: string;
    /** Registered block type name (canonical or alias) in the {@link BlockRegistry}. */
    Type: string;
    /** Typed properties validated by the registered block schema. */
    Props: PageJsonObject;
    /** Optional nested child blocks for container/layout blocks. */
    Children?: IPageBlock[];
    /** Optional visual variant hint (for example default, accent, dark, compact). */
    Variant?: string;
    /** Whether this block is currently hidden without deleting it. */
    Hidden?: boolean;
}

/** Per-variant override patch keyed by `SplitTestVariant.VariantKey`. */
export interface IPageVariantOverride {
    /** Optional document title override for this split-test variant. */
    Title?: string;
    /** Optional meta description override for this split-test variant. */
    MetaDescription?: string;
    /** Map of `Block.ID` to partial block prop overrides merged server-side before SSR. */
    BlockPropOverrides?: Record<string, PageJsonObject>;
    /** Optional block IDs to hide for this variant. */
    HiddenBlockIDs?: string[];
    /** Optional complete replacement block array when a variant restructures layout. */
    ReplaceBlocks?: IPageBlock[];
}

/** `PageVersion.SpecJSON` — extensible component-AST specification. */
export interface IPageSpec {
    /** Schema version of the block AST (positive integer, currently 1). */
    SchemaVersion: number;
    /** Layout template identifier (for example single-column, split-hero, microsite-shell). */
    Layout?: string;
    /** Ordered array of component blocks rendered server-side. */
    Blocks: IPageBlock[];
    /** Optional per-variant overrides keyed by `SplitTestVariant.VariantKey`. */
    VariantOverrides?: Record<string, IPageVariantOverride>;
    /** Optional theme token overrides layered over the pinned BrandKit CSS custom properties. */
    ThemeTokenOverrides?: Record<string, string>;
    /** Optional structured JSON-LD data objects. */
    StructuredData?: PageJsonObject[];
}

/** `PageVersion.Configuration` — SSR caching, CSP/island hints, and version metadata. */
export interface IPageVersionConfiguration {
    /** Server-side HTML cache TTL in seconds. */
    CacheTTLSeconds?: number;
    /** Additional allowlisted script/frame origins for custom embedded islands. */
    AllowedIslandOrigins?: string[];
    /** Optional prompt or brief summary used when AI composed this version. */
    GenerationBrief?: string;
    /** Extensible page version settings. */
    Custom?: PageJsonObject;
}

/** Named brand color token (mirrors `IBrandColor`). */
export interface IBrandColorInput {
    /** Token name (for example Primary, Accent, Surface, Text). */
    Name: string;
    /** CSS hex color value, for example `#0076B6`. */
    Value: string;
    /** Optional usage notes. */
    Usage?: string;
}

/** Typography assignment for a text role (mirrors `IBrandTypeface`). */
export interface IBrandTypefaceInput {
    /** Semantic text role (for example Headline, Body, Caption, Monospace). */
    Role: string;
    /** Font family name. */
    FontFamily: string;
    /** Optional numeric font weight. */
    Weight?: number;
}

/** BrandKit `Style` input — only the palette and typography matter to page rendering. */
export interface IBrandKitStyleInput {
    Palette?: IBrandColorInput[];
    Typography?: IBrandTypefaceInput[];
}

/** BrandKit `WebTokens` input (mirrors `IBrandWebTokens`). */
export interface IBrandWebTokensInput {
    /** Default corner radius in pixels. */
    BorderRadiusPx?: number;
    /** Default button shape style. */
    ButtonStyle?: 'rounded' | 'pill' | 'square';
    /** Default layout spacing density. */
    Density?: 'compact' | 'comfortable' | 'spacious';
    /** `MJ: Files` ID for the light-surface logo mark. */
    LightMarkFileID?: string;
    /** `MJ: Files` ID for the dark-surface logo mark. */
    DarkMarkFileID?: string;
    /** `MJ: Files` ID for the horizontal wordmark. */
    WordmarkFileID?: string;
    /** `MJ: Files` ID for the browser favicon. */
    FaviconFileID?: string;
}

/** Severity of a page-spec diagnostic. */
export type PageSpecDiagnosticSeverity = 'error' | 'warning';

/** One validation finding produced by {@link ValidatePageSpec}. */
export interface PageSpecDiagnostic {
    Severity: PageSpecDiagnosticSeverity;
    /** Stable machine-readable code (for example `BLOCK_ID_DUPLICATE`). */
    Code: string;
    /** JSON-path-like location (for example `Blocks[2].Props.Href`). */
    Path: string;
    /** Human-readable explanation. */
    Message: string;
}
