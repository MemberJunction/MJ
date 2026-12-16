/**
 * @fileoverview Nonce-protected SSR document renderer for MJ Pages.
 *
 * Pipeline: sanitize spec → apply the visitor's split-test variant → render visible blocks
 * through the {@link BlockRegistry} → wrap in an HTML5 document whose only inline `<style>` and
 * `<script>` elements carry the per-request nonce that the {@link BuildPageCspHeader} policy allows.
 * @module @memberjunction/public-pages-core
 */
import { BlockRegistry, RenderIslandMarkup, type BlockRenderContext, type IslandKind } from './block-registry.js';
import { CompileBrandKitCssVariables, type CompileBrandKitCssInput, type CompiledBrandKitCss } from './brand-css.js';
import { BuildPageCspHeader, GenerateCspNonce, IsValidCspNonce, NormalizeCspOrigins } from './csp.js';
import { EscapeAttribute, EscapeHtml, SanitizeUrl, SerializeJsonForScript } from './escape.js';
import { SanitizePageSpec } from './validator.js';
import { ApplyVariantOverrides } from './variants.js';
import type { IPageBlock, IPageSpec } from './types.js';

/** Robots directive tokens accepted in the `robots` meta tag. */
const ROBOTS_TOKENS = new Set<string>(['index', 'noindex', 'follow', 'nofollow', 'noarchive', 'nosnippet']);

/** Base stylesheet for core blocks. Reads only `--mj-page-*` tokens produced by the BrandKit compiler. */
export const PAGE_BASE_CSS = [
    '*,*::before,*::after{box-sizing:border-box}',
    'html{-webkit-text-size-adjust:100%}',
    'body{margin:0;background:var(--mj-page-bg);color:var(--mj-page-text);font-family:var(--mj-page-font-body);line-height:1.6}',
    'h1,h2,h3,h4{font-family:var(--mj-page-font-heading);line-height:1.2;margin:0 0 .6em}',
    'a{color:var(--mj-page-primary)}',
    'img{max-width:100%;height:auto;border-radius:var(--mj-page-radius)}',
    '.mjp-container{max-width:72rem;margin:0 auto;padding:0 1.5rem}',
    '.mjp-block{padding:var(--mj-page-section-spacing) 0}',
    '.mjp-hero{background:var(--mj-page-surface)}',
    '.mjp-hero-grid,.mjp-split{display:grid;gap:2.5rem;align-items:center;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr))}',
    '.mjp-split.mjp-reverse .mjp-split-image{order:-1}',
    '.mjp-align-center{text-align:center}',
    '.mjp-hero-title{font-size:clamp(2rem,5vw,3.5rem)}',
    '.mjp-eyebrow{text-transform:uppercase;letter-spacing:.08em;font-size:.85rem;color:var(--mj-page-text-muted);margin:0 0 .75rem}',
    '.mjp-lead{font-size:1.2rem;color:var(--mj-page-text-muted)}',
    '.mjp-actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1.5rem}',
    '.mjp-button{display:inline-block;padding:.75rem 1.4rem;border-radius:var(--mj-page-button-radius);font-weight:600;text-decoration:none;border:2px solid var(--mj-page-primary)}',
    '.mjp-button-primary{background:var(--mj-page-primary);color:var(--mj-page-on-primary)}',
    '.mjp-button-secondary{background:transparent;color:var(--mj-page-primary)}',
    '.mjp-tone-primary .mjp-button-secondary,.mjp-tone-accent .mjp-button-secondary{border-color:currentColor;color:inherit}',
    '.mjp-stat-grid{display:grid;gap:1.5rem;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));margin:0}',
    '.mjp-stat{display:flex;flex-direction:column-reverse}',
    '.mjp-stat-value{margin:0;font-size:2.4rem;font-weight:700;color:var(--mj-page-primary)}',
    '.mjp-stat-label,.mjp-stat-description{margin:0;color:var(--mj-page-text-muted)}',
    '.mjp-prose{max-width:48rem}',
    '.mjp-faq-item{border-bottom:1px solid var(--mj-page-border);padding:1rem 0}',
    '.mjp-faq-item summary{cursor:pointer;font-weight:600}',
    '.mjp-cta{text-align:center}',
    '.mjp-cta .mjp-actions{justify-content:center}',
    '.mjp-tone-primary{background:var(--mj-page-primary);color:var(--mj-page-on-primary)}',
    '.mjp-tone-accent{background:var(--mj-page-accent);color:var(--mj-page-on-accent)}',
    '.mjp-tone-surface{background:var(--mj-page-surface)}',
    '.mjp-nav,.mjp-footer{padding:1rem 0}',
    '.mjp-nav{border-bottom:1px solid var(--mj-page-border)}',
    '.mjp-nav-inner,.mjp-footer-inner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:1rem}',
    '.mjp-nav-brand{display:flex;align-items:center;gap:.5rem;font-weight:700;color:var(--mj-page-text);text-decoration:none}',
    '.mjp-nav-logo{height:2rem;width:auto}',
    '.mjp-nav-links,.mjp-footer-links{display:flex;flex-wrap:wrap;gap:1.25rem;list-style:none;margin:0;padding:0}',
    '.mjp-footer{border-top:1px solid var(--mj-page-border);color:var(--mj-page-text-muted);font-size:.9rem}',
    'mj-page-island{display:block;min-height:6rem;border:1px dashed var(--mj-page-border);border-radius:var(--mj-page-radius);padding:1.5rem}',
    'mj-page-island[data-island-state="hydrated"]{border:0;padding:0}',
    '.mjp-island-fallback{color:var(--mj-page-text-muted)}',
    'mj-pages-beacon{display:none}',
    '.mjp-skip{position:absolute;left:-999px}',
    '.mjp-skip:focus{left:1rem;top:1rem;background:var(--mj-page-bg);padding:.5rem}',
    '@media (prefers-reduced-motion: reduce){*{scroll-behavior:auto}}',
].join('\n');

/**
 * Island + beacon bootstrapper (inline module script, nonce-protected). Defines the
 * `mj-page-island` / `mj-pages-beacon` elements, hydrates islands on intersection by appending
 * nonce'd module scripts (allowed through `'strict-dynamic'`), and reports CTA clicks and form
 * starts with `navigator.sendBeacon` only when a consented beacon element is present.
 */
export const PAGE_ISLAND_BOOTSTRAP_SCRIPT = [
    "const boot=document.querySelector('script[data-mj-pages-bootstrap]');const nonce=boot?boot.nonce:'';",
    "for(const tag of ['mj-page-island','mj-pages-beacon']){if(!customElements.get(tag)){customElements.define(tag,class extends HTMLElement{});}}",
    'const loaded=new Set();',
    "function hydrate(el){if(el.dataset.islandState!=='pending')return;el.dataset.islandState='visible';const src=el.dataset.islandSrc;",
    "if(src&&!loaded.has(src)){loaded.add(src);const s=document.createElement('script');s.type='module';s.src=src;s.nonce=nonce;document.head.appendChild(s);}",
    "el.dispatchEvent(new CustomEvent('mj-page-island-visible',{bubbles:true,detail:{kind:el.dataset.islandKind,id:el.dataset.islandId}}));}",
    "const islands=document.querySelectorAll('mj-page-island[data-island-lazy=\"intersection\"]');",
    "if('IntersectionObserver' in window){const io=new IntersectionObserver((entries)=>{for(const e of entries){if(e.isIntersecting){io.unobserve(e.target);hydrate(e.target);}}},{rootMargin:'200px'});islands.forEach((el)=>io.observe(el));}else{islands.forEach(hydrate);}",
    "const beacon=document.querySelector('mj-pages-beacon[data-endpoint]');",
    'if(beacon&&navigator.sendBeacon){const d=beacon.dataset;const send=(type,props)=>{try{navigator.sendBeacon(d.endpoint,new Blob([JSON.stringify({PageID:d.pageId,VariantKey:d.variantKey||null,EventType:type,SessionID:d.sessionId||null,Properties:props||{}})],{type:\'text/plain;charset=UTF-8\'}));}catch(_e){}};',
    "document.addEventListener('click',(ev)=>{const t=ev.target instanceof Element?ev.target.closest('[data-mj-cta]'):null;if(t){send('Page CTA',{Label:t.getAttribute('data-mj-cta')});}});",
    "let started=false;document.addEventListener('focusin',(ev)=>{if(started)return;const f=ev.target instanceof Element?ev.target.closest('mj-page-island[data-island-kind=\"form\"]'):null;if(f){started=true;send('Form Start',{IslandID:f.dataset.islandId});}});}",
].join('\n');

/** Beacon emission settings (the caller decides consent). */
export interface PageBeaconOptions {
    /** Emit `<mj-pages-beacon>` only when true AND `Consented` is true. */
    Enabled: boolean;
    /** True when the visitor's consent mode allows analytics beacons. */
    Consented: boolean;
    /** Same-origin or allowlisted endpoint that receives beacon POSTs. */
    Endpoint: string;
    PageID: string;
    SessionID?: string | null;
}

/** Open Graph / SEO metadata. */
export interface PageSeoOptions {
    CanonicalURL?: string | null;
    /** MJ `RobotsPolicy` (`'Index, Follow'`) or raw tokens (`'noindex, nofollow'`). */
    RobotsPolicy?: string | null;
    OGImageURL?: string | null;
    OGType?: string | null;
    SiteName?: string | null;
    FaviconURL?: string | null;
    /** BCP-47 language tag for `<html lang>` (default `en`). */
    Lang?: string | null;
}

/** Input to {@link RenderPageDocument}. */
export interface RenderPageDocumentInput {
    Spec: IPageSpec;
    /** Fallback document title (variant `Title` overrides win). */
    Title: string;
    MetaDescription?: string | null;
    /** Split-test variant key assigned BEFORE rendering (null/undefined → control). */
    VariantKey?: string | null;
    /** Per-request nonce; generated when omitted. */
    Nonce?: string;
    /** BrandKit input or an already compiled result. */
    Brand?: CompileBrandKitCssInput | CompiledBrandKitCss | null;
    Seo?: PageSeoOptions;
    Beacon?: PageBeaconOptions | null;
    AllowedIslandOrigins?: readonly string[];
    /** `frame-ancestors` sources for the CSP (default `'none'`). */
    FrameAncestors?: readonly string[];
    Registry?: BlockRegistry;
    /** Page identity stamped on `<body data-page-id>` for client tooling. */
    PageID?: string | null;
}

/** Output of {@link RenderPageDocument}. */
export interface RenderedPageDocument {
    Html: string;
    Nonce: string;
    /** Strict CSP matching the nonce (set as the `Content-Security-Policy` header). */
    ContentSecurityPolicy: string;
    Title: string;
    AppliedVariantKey: string | null;
    /** Island kinds present on the page. */
    Islands: IslandKind[];
    Brand: CompiledBrandKitCss;
}

/** Options for {@link RenderPageBody}. */
export interface RenderPageBodyOptions {
    Registry?: BlockRegistry;
    AllowedIslandOrigins?: readonly string[];
}

/** Renders a (sanitized) block list into HTML; hidden blocks are skipped; island kinds are reported. */
export function RenderPageBody(blocks: IPageBlock[], options: RenderPageBodyOptions = {}): { Html: string; Islands: IslandKind[] } {
    const registry = options.Registry ?? BlockRegistry.Default;
    const origins = NormalizeCspOrigins(options.AllowedIslandOrigins);
    const islands = new Set<IslandKind>();
    const renderList = (list: IPageBlock[]): string => list.filter((b) => b.Hidden !== true).map(renderOne).join('');
    const renderOne = (block: IPageBlock): string => {
        const definition = registry.Get(block.Type);
        if (!definition) {
            return '';
        }
        if (definition.Island) {
            islands.add(definition.Island);
        }
        const context: BlockRenderContext = {
            Block: block,
            Props: block.Props,
            RenderChildren: () => (definition.AcceptsChildren && block.Children ? renderList(block.Children) : ''),
            AllowedIslandOrigins: origins,
            RenderIsland: (input) => RenderIslandMarkup(input, origins),
        };
        return definition.Render(context);
    };
    return { Html: renderList(blocks), Islands: Array.from(islands) };
}

/** Converts `'Index, Follow'` (MJ RobotsPolicy) or raw tokens into a safe robots directive. */
export function NormalizeRobotsDirective(policy: string | null | undefined): string {
    const tokens = (policy ?? 'index, follow').toLowerCase().split(/[\s,]+/).filter((t) => ROBOTS_TOKENS.has(t));
    return tokens.length > 0 ? tokens.join(', ') : 'index, follow';
}

function isCompiled(brand: CompileBrandKitCssInput | CompiledBrandKitCss): brand is CompiledBrandKitCss {
    return 'CssText' in brand && 'Variables' in brand;
}

function buildHead(input: RenderPageDocumentInput, title: string, description: string | null, nonce: string, brand: CompiledBrandKitCss, spec: IPageSpec): string {
    const seo = input.Seo ?? {};
    const canonical = SanitizeUrl(seo.CanonicalURL ?? null, { AllowContactSchemes: false });
    const ogImage = SanitizeUrl(seo.OGImageURL ?? null, { AllowContactSchemes: false });
    const favicon = SanitizeUrl(seo.FaviconURL ?? null, { AllowContactSchemes: false, AllowDataImages: true });
    const ogType = seo.OGType && /^[a-z.:_-]{1,40}$/.test(seo.OGType) ? seo.OGType : 'website';
    const parts = [
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<title>${EscapeHtml(title)}</title>`,
        description ? `<meta name="description" content="${EscapeAttribute(description)}">` : '',
        `<meta name="robots" content="${EscapeAttribute(NormalizeRobotsDirective(seo.RobotsPolicy))}">`,
        canonical ? `<link rel="canonical" href="${EscapeAttribute(canonical)}">` : '',
        `<link rel="icon" href="${EscapeAttribute(favicon ?? 'data:,')}">`,
        `<meta property="og:title" content="${EscapeAttribute(title)}">`,
        description ? `<meta property="og:description" content="${EscapeAttribute(description)}">` : '',
        `<meta property="og:type" content="${EscapeAttribute(ogType)}">`,
        canonical ? `<meta property="og:url" content="${EscapeAttribute(canonical)}">` : '',
        ogImage ? `<meta property="og:image" content="${EscapeAttribute(ogImage)}">` : '',
        seo.SiteName ? `<meta property="og:site_name" content="${EscapeAttribute(seo.SiteName)}">` : '',
        `<style nonce="${EscapeAttribute(nonce)}">${brand.CssText}\n${PAGE_BASE_CSS}</style>`,
        ...(spec.StructuredData ?? []).map((item) => `<script type="application/ld+json" nonce="${EscapeAttribute(nonce)}">${SerializeJsonForScript(item)}</script>`),
    ];
    return parts.filter((p) => p.length > 0).join('\n');
}

function buildBeacon(beacon: PageBeaconOptions | null | undefined, variantKey: string | null): string {
    if (!beacon || !beacon.Enabled || !beacon.Consented) {
        return '';
    }
    const endpoint = SanitizeUrl(beacon.Endpoint, { AllowContactSchemes: false });
    if (!endpoint) {
        return '';
    }
    const attrs = [`data-endpoint="${EscapeAttribute(endpoint)}"`, `data-page-id="${EscapeAttribute(beacon.PageID)}"`];
    if (variantKey) attrs.push(`data-variant-key="${EscapeAttribute(variantKey)}"`);
    if (beacon.SessionID) attrs.push(`data-session-id="${EscapeAttribute(beacon.SessionID)}"`);
    return `<mj-pages-beacon ${attrs.join(' ')}></mj-pages-beacon>`;
}

/**
 * Renders a complete HTML5 document for one visitor. The spec is sanitized, the assigned variant
 * is applied before any HTML is produced, and every inline style/script carries the nonce that the
 * returned `ContentSecurityPolicy` allows.
 */
export function RenderPageDocument(input: RenderPageDocumentInput): RenderedPageDocument {
    const nonce = input.Nonce && IsValidCspNonce(input.Nonce) ? input.Nonce : GenerateCspNonce();
    const registry = input.Registry ?? BlockRegistry.Default;
    const sanitized = SanitizePageSpec(input.Spec, { Registry: registry });
    const applied = ApplyVariantOverrides(sanitized, input.VariantKey ?? null);
    const brandInput = input.Brand ?? {};
    const brand = isCompiled(brandInput)
        ? brandInput
        : CompileBrandKitCssVariables({ ...brandInput, ThemeTokenOverrides: { ...(brandInput.ThemeTokenOverrides ?? {}), ...(applied.Spec.ThemeTokenOverrides ?? {}) } });
    const title = (applied.Title ?? input.Title ?? '').trim() || 'Untitled page';
    const description = (applied.MetaDescription ?? input.MetaDescription ?? '').trim() || null;
    const body = RenderPageBody(applied.Spec.Blocks, { Registry: registry, AllowedIslandOrigins: input.AllowedIslandOrigins });
    const beacon = buildBeacon(input.Beacon, applied.AppliedVariantKey);
    const needsBootstrap = body.Islands.length > 0 || beacon.length > 0;
    const bootstrap = needsBootstrap ? `<script type="module" nonce="${EscapeAttribute(nonce)}" data-mj-pages-bootstrap>${PAGE_ISLAND_BOOTSTRAP_SCRIPT}</script>` : '';
    const lang = input.Seo?.Lang && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(input.Seo.Lang) ? input.Seo.Lang : 'en';
    const layout = applied.Spec.Layout ?? 'single-column';
    const bodyAttrs = [`class="mjp-page mjp-layout-${EscapeAttribute(layout)}"`];
    if (input.PageID) bodyAttrs.push(`data-page-id="${EscapeAttribute(input.PageID)}"`);
    if (applied.AppliedVariantKey) bodyAttrs.push(`data-variant-key="${EscapeAttribute(applied.AppliedVariantKey)}"`);
    const html = [
        '<!DOCTYPE html>',
        `<html lang="${EscapeAttribute(lang)}">`,
        `<head>\n${buildHead(input, title, description, nonce, brand, applied.Spec)}\n</head>`,
        `<body ${bodyAttrs.join(' ')}>`,
        '<a class="mjp-skip" href="#mjp-main">Skip to content</a>',
        `<main id="mjp-main">${body.Html}</main>`,
        beacon,
        bootstrap,
        '</body>',
        '</html>',
    ].filter((p) => p.length > 0).join('\n');
    return {
        Html: html,
        Nonce: nonce,
        ContentSecurityPolicy: BuildPageCspHeader({ Nonce: nonce, FrameAncestors: input.FrameAncestors, AllowedIslandOrigins: input.AllowedIslandOrigins }),
        Title: title,
        AppliedVariantKey: applied.AppliedVariantKey,
        Islands: body.Islands,
        Brand: brand,
    };
}
