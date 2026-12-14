/**
 * JSON shapes for MJ Pages in Core (`MJ: Page Domains`, `MJ: Pages`, and `MJ: Page Versions`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** `PageDomain.Configuration` — TLS/CDN provider metadata, redirects, and custom headers. */
export interface IPageDomainConfiguration {
    /** External SSL/custom-hostname provider record ID (for example Cloudflare for SaaS custom hostname ID). */
    ProviderHostnameID?: string;
    /** Optional apex-to-www or legacy path redirect map. */
    Redirects?: Array<{ FromPath: string; ToURL: string; StatusCode?: 301 | 302 }>;
    /** Custom HTTP response headers applied to all pages on this domain. */
    ResponseHeaders?: Record<string, string>;
    /** Optional default favicon URL override for the domain. */
    FaviconURL?: string;
    /** Extensible domain settings. */
    Custom?: Record<string, unknown>;
}

/** `Page.Configuration` — tracking/beacon policy, consent mode, navigation chrome, and page options. */
export interface IPageConfiguration {
    /** Whether the lightweight `<mj-pages-beacon>` script is automatically injected. */
    EnableBeacon?: boolean;
    /** Jurisdiction-aware tracking consent mode. */
    ConsentMode?: 'jurisdiction_auto' | 'require_opt_in' | 'opt_out' | 'functional_only';
    /** Allowlist of first-party cookie names permitted for attribution capture. */
    CookieCaptureAllowlist?: string[];
    /** Optional navigation bar / footer chrome configuration for microsites or multi-page trees. */
    Navigation?: {
        ShowHeader?: boolean;
        ShowFooter?: boolean;
        ShowBreadcrumbs?: boolean;
        Links?: Array<{ Label: string; Href: string; External?: boolean }>;
    };
    /** Optional custom `<head>` canonical URL override. */
    CanonicalURL?: string;
    /** Extensible page settings. */
    Custom?: Record<string, unknown>;
}

/** Single extensible component block inside `PageVersion.SpecJSON`. */
export interface IPageBlock {
    /** Stable block identifier within the page (targeted by split-test variant overrides). */
    ID: string;
    /** Registered block type name in the extensible BlockRegistry (for example HeroBanner, FormEmbed, CheckoutEmbed, Custom). */
    Type: string;
    /** Typed properties validated by the registered block schema. */
    Props: Record<string, unknown>;
    /** Optional nested child blocks for container/layout blocks. */
    Children?: IPageBlock[];
    /** Optional visual variant hint (for example default, accent, dark, compact). */
    Variant?: string;
    /** Whether this block is currently hidden without deleting it. */
    Hidden?: boolean;
}

/** Per-variant override patch keyed by `SplitTestVariant.VariantKey` inside `PageVersion.SpecJSON`. */
export interface IPageVariantOverride {
    /** Optional document title override for this split-test variant. */
    Title?: string;
    /** Optional meta description override for this split-test variant. */
    MetaDescription?: string;
    /** Map of `Block.ID` to partial block prop overrides merged server-side before SSR. */
    BlockPropOverrides?: Record<string, Record<string, unknown>>;
    /** Optional block IDs to hide for this variant. */
    HiddenBlockIDs?: string[];
    /** Optional complete replacement block array when a variant restructures layout. */
    ReplaceBlocks?: IPageBlock[];
}

/** `PageVersion.SpecJSON` — extensible component-AST specification for server-side rendering and island hydration. */
export interface IPageSpec {
    /** Schema version of the block AST (for example 1). */
    SchemaVersion: number;
    /** Layout template identifier (for example single-column, split-hero, microsite-shell). */
    Layout?: string;
    /** Ordered array of component blocks rendered server-side. */
    Blocks: IPageBlock[];
    /** Optional per-variant overrides keyed by `SplitTestVariant.VariantKey`. */
    VariantOverrides?: Record<string, IPageVariantOverride>;
    /** Optional theme token overrides layered over the pinned BrandKitVersion CSS custom properties. */
    ThemeTokenOverrides?: Record<string, string>;
    /** Optional structured JSON-LD data objects emitted in `<script type="application/ld+json">`. */
    StructuredData?: Array<Record<string, unknown>>;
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
    Custom?: Record<string, unknown>;
}
