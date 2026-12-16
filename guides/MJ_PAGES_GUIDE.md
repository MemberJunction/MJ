# MJ Pages Guide

MJ Pages turns a typed, validated block specification into fast, server-rendered HTML that a visitor
can open on your own domain — with split-test variants assigned before the HTML exists, brand tokens
pinned at publish time, a strict per-request Content Security Policy, and interactive pieces (forms,
checkout, widgets, custom elements) hydrated as lazy web-component islands. Editors compose pages in
MJ Explorer with a live, sanitized preview; agents and automations create, branch and publish pages
through four Core Actions.

Read this guide before you author a page programmatically, add a block type, embed an island, expose
pages on a custom domain, or change anything in the publish path. For how Pages fits with the public
edge, visitor telemetry and deployment, read the
[Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md).

| Package | Layer | Role |
|---|---|---|
| `@memberjunction/public-pages-core` (`packages/PublicPagesCore/`) | L0 runtime | Zero-dependency page AST, validation, sanitization, block registry, brand CSS, SSR renderer, CSP, path helpers. Runs on the server, in the browser and in tests |
| `@memberjunction/server` — `PagesEdgeRouter` and the `Pages:` actions (`packages/MJServer/src/pages/`) | Server shell | SSR edge on MJAPI and the four Core Actions |
| `@memberjunction/ng-pages` (`packages/Angular/Generic/pages/`) | L1 + L2 widgets | Composer workspace, block editor with WCAG audit, domain management, direct publisher |
| `PagesResourceComponent` in [`@memberjunction/ng-dashboards`](../packages/Angular/Explorer/dashboards/README.md) | L3 surface | The Pages app in MJ Explorer |
| [`@memberjunction/ng-public-host`](../packages/Angular/Explorer/public-host/README.md) | L3 browser shell | Hosts Open App public pages at `/p/<slug>` using the same L0 path helpers |

Entity classes live in [`@memberjunction/core-entities`](../packages/MJCoreEntities/README.md):
`MJ: Pages`, `MJ: Page Versions`, `MJ: Page Domains`, plus `MJ: Public Endpoints`,
`MJ: Engagement Events`, `MJ: Brand Kit Versions` and `MJ: Split Tests` / `MJ: Split Test Variants`
which Pages references.

![Public-Facing SSR Page and Hydrated Islands](./assets/marketing-core/mj-pages-ssr-and-islands.png)

---

## Contents

1. [Data model and lifecycle](#1-data-model-and-lifecycle)
2. [The page specification (`IPageSpec`)](#2-the-page-specification-ipagespec)
3. [Validation and sanitization](#3-validation-and-sanitization)
4. [The block registry](#4-the-block-registry)
5. [Brand tokens and the WCAG audit](#5-brand-tokens-and-the-wcag-audit)
6. [Rendering, CSP and islands](#6-rendering-csp-and-islands)
7. [The SSR edge: `PagesEdgeRouter`](#7-the-ssr-edge-pagesedgerouter)
8. [The composer: `@memberjunction/ng-pages` and the Pages app](#8-the-composer-memberjunctionng-pages-and-the-pages-app)
9. [Open App public pages: `@memberjunction/ng-public-host`](#9-open-app-public-pages-memberjunctionng-public-host)
10. [The four Core Actions](#10-the-four-core-actions)
11. [Production security and privacy checklist](#11-production-security-and-privacy-checklist)
12. [Related guides](#12-related-guides)

---

## 1. Data model and lifecycle

```mermaid
erDiagram
    PAGE_DOMAIN ||--o{ PAGE : "hosts"
    PAGE_DOMAIN |o--o| PAGE : "DefaultPageID"
    PAGE ||--o{ PAGE : "ParentPageID (microsite tree)"
    PAGE ||--|{ PAGE_VERSION : "has versions"
    PAGE |o--o| PAGE_VERSION : "CurrentPublishedVersionID"
    PAGE_VERSION }o--o| BRAND_KIT_VERSION : "PinnedBrandKitVersionID"
    PAGE }o--o| SPLIT_TEST : "SplitTestID"
    SPLIT_TEST ||--|{ SPLIT_TEST_VARIANT : "VariantKey"
    PUBLIC_ENDPOINT |o--o| PAGE : "ResourceType Page"
    PAGE ||--o{ ENGAGEMENT_EVENT : "SourceRecordID"
    PAGE {
        string Slug
        string PageKind
        string Status
        string PageGoal
        string RobotsPolicy
        string Configuration
    }
    PAGE_VERSION {
        int VersionNumber
        string Status
        string SpecJSON
        string Title
        string MetaDescription
        string Configuration
    }
    PAGE_DOMAIN {
        string Hostname
        string Status
        string SSLMode
        string VerificationToken
        string Configuration
    }
```

| Entity | Key fields |
|---|---|
| `MJ: Pages` | `Slug` (unique per domain, max 128), `PageDomainID`, `ParentPageID`, `PageKind` (`Content`, `Conversion`, `Custom`, `Event`, `Landing`, `Microsite`), `Status` (`Draft`, `Published`, `Paused`, `Archived`), `CurrentPublishedVersionID`, `BrandID` / `BrandKitID`, `SplitTestID`, `PageGoal` (`CTA Click`, `Form Submit`, `Checkout Complete`, `Custom`), `RobotsPolicy`, `Configuration` (`IPageConfiguration`) |
| `MJ: Page Versions` | `VersionNumber`, `Status` (`Draft`, `Published`, `Superseded`, `Archived`), `SpecJSON` (`IPageSpec`), `Title`, `MetaDescription`, `OGImageFileID`, `PinnedBrandKitVersionID`, `PublishedAt`, `PublishedByUserID`, `Configuration` (`IPageVersionConfiguration`: `CacheTTLSeconds`, `AllowedIslandOrigins`, `GenerationBrief`) |
| `MJ: Page Domains` | `Hostname`, `Status` (`Pending`, `Verified`, `Active`, `Disabled`), `SSLMode` (`Platform Managed`, `Reverse Proxy`), `VerificationToken`, `DefaultPageID`, `Configuration` (`IPageDomainConfiguration`: `Redirects`, `ResponseHeaders`, `FaviconURL`, `ProviderHostnameID`) |

A version is edited only while it is a `Draft`. Publishing pins the brand, sanitizes the spec, points
the page at the new version and supersedes the previous one; the live page always points at a
`Published` version.

```mermaid
stateDiagram-v2
    [*] --> Draft: Create Page From Brief or New page
    Draft --> Draft: SaveDraft or Clone Page As Split Variant
    Draft --> Published: Publish Page
    Published --> Superseded: a newer version is published
    Superseded --> [*]
    Published --> Archived
    Draft --> Archived
    Archived --> [*]
```

---

## 2. The page specification (`IPageSpec`)

`PageVersion.SpecJSON` holds an `IPageSpec` — a JSON block AST. Every value is a `PageJsonValue`,
so consumers work with an exhaustively typed tree and never with `unknown`.

| Field | Meaning |
|---|---|
| `SchemaVersion` | Positive integer, currently `CURRENT_PAGE_SPEC_SCHEMA_VERSION` (`1`) |
| `Layout` | `single-column`, `split-hero`, `microsite-shell`, `landing` or `wide` (`KNOWN_PAGE_LAYOUTS`); others render as single column |
| `Blocks` | Ordered `IPageBlock[]`: `ID` (stable, targeted by variant overrides), `Type` (canonical type or alias), `Props`, optional `Children`, `Variant`, `Hidden` |
| `VariantOverrides` | Keyed by `MJ: Split Test Variants.VariantKey`: `Title`, `MetaDescription`, `BlockPropOverrides` (block ID to partial props), `HiddenBlockIDs`, or `ReplaceBlocks` |
| `ThemeTokenOverrides` | `--mj-*` custom properties layered over the pinned brand tokens |
| `StructuredData` | JSON-LD objects (an entry without `@type` raises a warning), emitted in a nonce-protected script |

```typescript
import { CURRENT_PAGE_SPEC_SCHEMA_VERSION, type IPageSpec } from '@memberjunction/public-pages-core';

export const SUMMIT_LANDING_SPEC: IPageSpec = {
    SchemaVersion: CURRENT_PAGE_SPEC_SCHEMA_VERSION,
    Layout: 'landing',
    Blocks: [
        {
            ID: 'hero',
            Type: 'hero',
            Props: {
                Eyebrow: 'Northstar Labs',
                Headline: 'Summit 2027',
                Subheadline: 'Two days of hands-on sessions for data and platform teams.',
                CtaLabel: 'Reserve your seat',
                CtaHref: '#register',
            },
        },
        {
            ID: 'stats',
            Type: 'stats',
            Props: {
                Items: [
                    { Value: '40+', Label: 'Sessions' },
                    { Value: '12', Label: 'Hands-on labs' },
                ],
            },
        },
        {
            ID: 'register',
            Type: 'form-embed',
            Props: {
                Headline: 'Register for Summit 2027',
                FormKey: 'summit-2027-registration',
                ActionUrl: '/api/summit/registrations',
            },
        },
        { ID: 'footer', Type: 'footer', Props: { LegalName: 'Northstar Labs' } },
    ],
    VariantOverrides: {
        B: {
            BlockPropOverrides: { hero: { Headline: 'Summit 2027: build what ships next' } },
        },
    },
    StructuredData: [{ '@context': 'https://schema.org', '@type': 'Event', name: 'Summit 2027' }],
};
```

Variant `A` (the control) needs no entry: an assigned key with no override renders the base layout
and is still attributed to its arm.

---

## 3. Validation and sanitization

**Validation rejects; sanitization strips.** `ValidatePageSpec` reports every problem so an editor
or agent can fix it; `SanitizePageSpec` always produces a safe copy, and the renderer sanitizes
again internally, so even a bad persisted spec cannot emit unsafe HTML.

```typescript
import {
    ParseAndSanitizePageSpec,
    ValidatePageSpec,
    type IPageSpec,
    type PageSpecDiagnostic,
} from '@memberjunction/public-pages-core';

export function DescribeSpecProblems(specJson: string): string[] {
    const validation = ValidatePageSpec(specJson);
    const describe = (d: PageSpecDiagnostic): string => `${d.Severity} ${d.Code} at ${d.Path}: ${d.Message}`;
    return [...validation.Errors, ...validation.Warnings].map(describe);
}

export function LoadRenderableSpec(specJson: string): IPageSpec | null {
    const { Validation, Spec } = ParseAndSanitizePageSpec(specJson);
    return Validation.Valid ? Spec : null;
}
```

| Rule | Enforcement |
|---|---|
| Structure | `SPEC_JSON_INVALID`, `SPEC_NOT_OBJECT`, `SCHEMA_VERSION_INVALID` / `SCHEMA_VERSION_NEWER`, `BLOCKS_NOT_ARRAY`, `BLOCK_TYPE_UNKNOWN`, `PROPS_NOT_OBJECT` |
| Identity | Block IDs match `^[A-Za-z][A-Za-z0-9_-]{0,63}$` and are unique (`BLOCK_ID_INVALID`, `BLOCK_ID_DUPLICATE`) |
| Bounds | `MAX_BLOCKS_PER_PAGE` (500), `MAX_BLOCK_NESTING_DEPTH` (8), `MAX_VARIANT_OVERRIDES` (26), `MAX_STRUCTURED_DATA_ITEMS` (20), variant keys up to 64 characters |
| Variants | Overrides must target existing block IDs (`VARIANT_BLOCK_UNKNOWN`) with valid keys (`VARIANT_KEY_INVALID`) |
| Content | Script, event-handler and executable-URL content is rejected (`UNSAFE_CONTENT`) |
| URLs | Only `https:`, `http:`, site-relative, `#`, `?`, `mailto:`, `tel:` (and base64 raster `data:image/*` for image props). `javascript:`, `vbscript:`, `data:text/html`, SVG data URLs, protocol-relative `//host` and whitespace or control-character smuggling are rejected after HTML entity decoding (`UNSAFE_URL`) |
| Rich text | Allowlisted tags and attributes; executable containers dropped with their content; no `style` or `on*`; `rel="noopener noreferrer"` added to `target="_blank"`; output always balanced (`SanitizeRichTextHtml`). Markdown goes through `RenderMarkdownToHtml` and the same sanitizer |
| Theme tokens | Names must be `--mj-*`; values follow a conservative grammar with no `;`, `{`, `}`, `url(`, `expression(`, `@import` or comments (`THEME_TOKEN_NAME_INVALID`, `THEME_TOKEN_VALUE_UNSAFE`) |
| Structured data | Objects only, size-bounded, `@type` expected (`STRUCTURED_DATA_*`); serialized with `SerializeJsonForScript` so `</script>` cannot break out |

---

## 4. The block registry

`BlockRegistry` maps block types to typed prop schemas and render functions. `BlockRegistry.Default`
ships with the twelve core blocks (`CORE_BLOCK_TYPES`, built by `CreateDefaultBlockRegistry`). Type
names and aliases share one case- and separator-insensitive namespace, so `HeroBanner`, `hero banner`
and `hero` resolve to the same block.

| Type | Category | Selected aliases | Island |
|---|---|---|---|
| `hero` | layout | `HeroBanner`, `Banner` | — |
| `split-feature` | content | `SplitFeature`, `Feature`, `MediaText` | — |
| `stats` | content | `StatsBar`, `Statistics`, `Metrics` | — |
| `rich-text` | content | `RichText`, `Text`, `Markdown`, `Html` | — |
| `faq` | content | `FAQList`, `Accordion` | — |
| `cta` | conversion | `CallToAction`, `CTABand` | — |
| `nav` | navigation | `NavBar`, `Navigation`, `Header` | — |
| `footer` | navigation | `SiteFooter`, `PageFooter` | — |
| `form-embed` | embed | `FormEmbed`, `Form`, `EmbeddedForm` | `form` |
| `checkout-embed` | embed | `CheckoutEmbed`, `Checkout`, `Payment` | `checkout` |
| `widget-embed` | embed | `WidgetEmbed`, `Widget`, `ChatWidget` | `widget` |
| `custom-island` | embed | `CustomIsland`, `Island`, `WebComponent` | `custom` |

Prop kinds (`BlockPropKind`): `string`, `text`, `html`, `url`, `image-url`, `number`, `boolean`,
`enum`, `string-list`, `object-list`, `json`. The editor generates its inputs from these schemas, and
`ValidateProps` / `SanitizeProps` enforce them (default limits: 2,000 characters per field, 100 KB per
HTML field, 50 items per list).

### 4.1 Adding blocks from an Open App

An `IBlockPlugin` contributes blocks and aliases. Render functions receive already-sanitized props
and must escape everything they interpolate with the helpers this package exports.

```typescript
import {
    BlockRegistry,
    EscapeHtml,
    ReadJsonObjectArray,
    ReadJsonString,
    type BlockRenderContext,
    type IBlockPlugin,
} from '@memberjunction/public-pages-core';

function renderSpeakerGrid(ctx: BlockRenderContext): string {
    const cards = ReadJsonObjectArray(ctx.Props, 'Speakers')
        .map((speaker) => {
            const name = EscapeHtml(ReadJsonString(speaker, 'Name') ?? '');
            const title = EscapeHtml(ReadJsonString(speaker, 'Title') ?? '');
            return `<li class="nsl-speaker"><strong>${name}</strong><span>${title}</span></li>`;
        })
        .join('');
    return `<section class="mjp-block" data-block-type="speaker-grid"><ul>${cards}</ul></section>`;
}

const SUMMIT_BLOCKS: IBlockPlugin = {
    Name: 'Northstar Summit Blocks',
    Blocks: [
        {
            Type: 'speaker-grid',
            DisplayName: 'Speaker Grid',
            Category: 'content',
            Props: {
                Speakers: {
                    Kind: 'object-list',
                    Required: true,
                    MaxItems: 24,
                    Items: {
                        Name: { Kind: 'string', Required: true, MaxLength: 120 },
                        Title: { Kind: 'string', MaxLength: 160 },
                    },
                },
            },
            Render: renderSpeakerGrid,
        },
    ],
    Aliases: { Tickets: 'checkout-embed' },
};

BlockRegistry.Default.RegisterPlugin(SUMMIT_BLOCKS);
```

Registering a type or alias that already resolves to a different block **throws and leaves the
registry untouched** unless `{ AllowOverride: true }` is passed; an alias may never shadow another
block's canonical type. Register plugins at startup on every tier that renders or edits pages — the
server edge and the composer must see the same registry, or the server will reject blocks the editor
offered (`BLOCK_TYPE_UNKNOWN`). Use `BlockRegistry.Clone()` for an isolated registry in tests.

### 4.2 Microsites

A microsite is a tree of pages linked by `ParentPageID` on one domain. The edge resolves
`/a/b/c` by walking slugs and requiring each child's `ParentPageID` to match its parent, so a slug
reached by the wrong path is a 404. `BuildMicrositeNavigation` compiles the tree into navigation
nodes with `Active` / `InActiveTrail` flags (published pages only unless `IncludeUnpublished`, depth
capped at `MAX_NAVIGATION_DEPTH`), using a UUID-safe comparer by default:

```typescript
import { UUIDsEqual } from '@memberjunction/global';
import {
    BuildMicrositeNavigation,
    type MicrositeNavigationNode,
    type MicrositePageInput,
} from '@memberjunction/public-pages-core';

export function BuildSummitNavigation(pages: readonly MicrositePageInput[], currentPageID: string, rootPageID: string): MicrositeNavigationNode[] {
    return BuildMicrositeNavigation(pages, {
        BasePath: '/',
        CurrentPageID: currentPageID,
        RootPageID: rootPageID,
        IDsEqual: UUIDsEqual,
    });
}
```

---

## 5. Brand tokens and the WCAG audit

`CompileBrandKitCssVariables` turns a brand kit's `Style` (palette and typography) and `WebTokens`
(radius, button shape, density, logo file IDs) into safe custom properties and a contrast report.
Palette entries map to roles by name (`Primary`, `Accent`, `Background`, `Surface`, `Text`, `Muted`,
`Border`); missing roles use `DEFAULT_PAGE_PALETTE`.

| Variables | Source |
|---|---|
| `--mj-page-primary`, `--mj-page-accent`, `--mj-page-bg`, `--mj-page-surface`, `--mj-page-text`, `--mj-page-text-muted`, `--mj-page-border` | Palette roles |
| `--mj-page-on-primary`, `--mj-page-on-accent` | Derived: `#ffffff` or `#111111`, whichever passes (`PickAccessibleForeground`) |
| `--mj-page-font-heading`, `--mj-page-font-body`, `--mj-page-font-mono` | Typography roles |
| `--mj-page-radius`, `--mj-page-button-radius`, `--mj-page-section-spacing` | `WebTokens` |

`ThemeTokenOverrides` are merged **first**, so the audit checks exactly the colors the page renders
with. Pairs checked against the exact, unrounded ratio: text and muted text on background and
surface, on-primary and on-accent, and primary links on background and surface at **4.5:1**
(`WCAG_AA_NORMAL_TEXT_RATIO`); primary as large text or UI at **3:1** (`WCAG_AA_LARGE_TEXT_RATIO`).
`RatioDisplay` truncates for display, so `#76767f` on white shows `4.49` and fails instead of rounding
to a false `4.50`. A non-hex override cannot be verified and makes `PassesAA` false.

```typescript
import { CompileBrandKitCssVariables, type ContrastCheck } from '@memberjunction/public-pages-core';

const compiled = CompileBrandKitCssVariables({
    Style: {
        Palette: [
            { Name: 'Primary', Value: '#1f4fd1' },
            { Name: 'Accent', Value: '#0f766e' },
            { Name: 'Text', Value: '#14171f' },
        ],
        Typography: [{ Role: 'Headline', FontFamily: 'Inter', Weight: 700 }],
    },
    WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'pill', Density: 'comfortable' },
});

const failing: ContrastCheck[] = compiled.Contrast.Checks.filter((check) => !check.Passes);
if (!compiled.Contrast.PassesAA) {
    console.warn(failing.map((c) => `${c.Pair}: ${c.RatioDisplay} (needs ${c.Required})`).join('\n'));
}
```

On the server the brand comes from `BrandKitEngine` (see the
[Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md)): publishing pins an immutable
`MJ: Brand Kit Versions` row, and rendering uses only that pinned snapshot.

---

## 6. Rendering, CSP and islands

### 6.1 `RenderPageDocument`

`RenderPageDocument(input: RenderPageDocumentInput): RenderedPageDocument` renders a complete HTML5
document for one visitor. It sanitizes the spec, applies the assigned variant **before** any HTML is
produced, compiles brand tokens (unless given an already compiled result), and returns the HTML with
a matching `ContentSecurityPolicy`.

```typescript
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    GenerateCspNonce,
    ParseAndSanitizePageSpec,
    RenderPageDocument,
    type RenderedPageDocument,
} from '@memberjunction/public-pages-core';

/** Renders a page's current published version for an internal preview (no beacon, no framing). */
export async function RenderPublishedPreview(
    page: MJPageEntity,
    variantKey: string | null,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<RenderedPageDocument | null> {
    const result = await RunView.FromMetadataProvider(provider).RunView<MJPageVersionEntity>(
        {
            EntityName: 'MJ: Page Versions',
            ExtraFilter: `PageID='${EscapeSQLString(page.ID)}' AND Status='Published'`,
            ResultType: 'entity_object',
        },
        contextUser,
    );
    if (!result.Success) {
        throw new Error(`Could not load page versions: ${result.ErrorMessage}`);
    }
    const version = result.Results.find((v) => UUIDsEqual(v.ID, page.CurrentPublishedVersionID));
    if (!version) {
        return null;
    }
    const { Spec } = ParseAndSanitizePageSpec(version.SpecJSON);
    if (!Spec) {
        return null;
    }
    return RenderPageDocument({
        Spec,
        Title: version.Title ?? page.Name,
        MetaDescription: version.MetaDescription,
        VariantKey: variantKey,
        Nonce: GenerateCspNonce(),
        Seo: { RobotsPolicy: 'Noindex, Nofollow' },
        AllowedIslandOrigins: version.ConfigurationObject?.AllowedIslandOrigins ?? [],
        PageID: page.ID,
    });
}
```

Set `doc.ContentSecurityPolicy` as the `Content-Security-Policy` response header and send `doc.Html`.
The output contains only the visitor's arm, one nonce-protected `<style>`, nonce-protected JSON-LD,
semantic block markup with no inline `style` attributes, a skip link, and — only when islands or a
consented beacon are present — one nonce-protected module bootstrapper. `AssignedVariantKey` is the
arm the visitor was given; `AppliedVariantKey` is the override that was merged (null for a control
arm with no override). Both are stamped on `<body data-variant-key>` and on the beacon so control
traffic is attributed.

### 6.2 The page CSP

`BuildPageCspHeader` (used by `RenderPageDocument`) emits:

| Directive | Value |
|---|---|
| `default-src` | `'none'` |
| `script-src` | `'nonce-…' 'strict-dynamic'` plus validated island origins |
| `style-src` | `'nonce-…'` only |
| `img-src`, `font-src` | `'self' https: data:` plus extra image origins |
| `connect-src` | `'self'`, island origins, extra connect origins (the edge adds the beacon origin) |
| `frame-src` | island origins, otherwise `'none'` |
| `form-action` | `'self'` plus island origins |
| `frame-ancestors` | From the endpoint's `AllowedFrameDomains`; `'none'` when empty |
| `base-uri`, `object-src` | `'none'` |

Nonces come from `GenerateCspNonce` (128 bits, `CSP_NONCE_BYTES`). `BuildPageCspHeader` throws on a
malformed nonce rather than emit a weak policy; `RenderPageDocument` replaces an invalid input nonce
with a fresh one.

### 6.3 Islands

Embed blocks render an `<mj-page-island>` placeholder with accessible fallback content and
`data-island-lazy="intersection"`. The bootstrapper hydrates each island when it scrolls into view,
and every island ends in `data-island-state="hydrated"` (fallback removed) or `"error"`
(`role="alert"` with a **Try again** button).

| Island | With an allowlisted `Src` | With no `Src` — built-in adapter |
|---|---|---|
| any | The module is imported; an exported `mount(el, ctx)` or `hydrate(el, ctx)` owns the island, else the `data-island-component` element is awaited (`ISLAND_DEFINE_TIMEOUT_MS`, 8 s) and mounted | — |
| `form` | | A native form from `Config.Fields` (or Name and Email, up to `MAX_NATIVE_FORM_FIELDS`). Submits JSON to `ActionUrl` (same origin or an allowed island origin), or raises the cancelable `mj-page-island-submit` event. Success only after a 2xx or a host `Acknowledge()`; then emits `mj-page-form-submit` and sends the `Form Submit` beacon |
| `checkout` | | Summary card from `Config.Plan` / `Price` / `Summary`, CTA emits `mj-page-checkout-start` and the `Checkout Start` beacon |
| `widget` | | Disclosure button (`aria-expanded`) and panel; `Widget Open` beacon |
| `custom` | | Mounts `data-island-component` once defined (`CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS`), or immediately with `FallbackText` visible; with neither, `error` and Retry |

Island DOM is built with `textContent` and `setAttribute` only — island `Config` is untrusted and
must never contain secrets. A `Src` whose origin is not in `AllowedIslandOrigins` is dropped at
render time (`IsIslandSourceAllowed`).

**Form submission contract.** A native form never reports a submission it cannot prove was received.
Without an `ActionUrl`, the host page must claim the event synchronously and acknowledge it:

```typescript
import { PAGE_ISLAND_SUBMIT_EVENT, type PageIslandSubmitDetail } from '@memberjunction/public-pages-core';

function isIslandSubmitEvent(event: Event): event is CustomEvent<PageIslandSubmitDetail> {
    return event instanceof CustomEvent && event.type === PAGE_ISLAND_SUBMIT_EVENT;
}

export function ClaimSummitRegistrations(save: (fields: Record<string, string>) => Promise<void>): void {
    document.addEventListener(PAGE_ISLAND_SUBMIT_EVENT, (event: Event) => {
        if (!isIslandSubmitEvent(event) || event.detail.FormKey !== 'summit-2027-registration') {
            return;
        }
        event.preventDefault();
        save(event.detail.Fields).then(
            () => event.detail.Acknowledge(),
            () => event.detail.Reject('We could not save your registration. Please try again.'),
        );
    });
}
```

With no claiming listener, no acknowledgement within `FORM_SUBMIT_ACK_TIMEOUT_MS` (15 s), a
`Reject(message)`, a non-2xx or a network failure, the form keeps the entered values, sets
`data-form-state="error"` with `data-form-error` (`no-handler`, `timeout`, `rejected`, `http`,
`network`), shows a `role="alert"` message and turns the submit button into an enabled **Retry**.

---

## 7. The SSR edge: `PagesEdgeRouter`

MJAPI mounts the edge pre-auth at `ApiRoute(PAGES_MOUNT_PATH)` (`/pages`) through
`CreatePagesEdgeRouter`. Every request runs on a fresh isolated provider as the principal named by
`MJ_PAGES_CONTEXT_USER`.

| Route | Purpose |
|---|---|
| `GET /pages/` | The domain's `DefaultPageID` |
| `GET /pages/*path` | Slug path on the resolved domain (or among domain-less pages) |
| `GET /pages/domain/:hostname[/*path]` | Explicit hostname |
| `POST /pages/_beacon` | Consented client events (`PAGES_BEACON_PATH`, 8 KB limit) |

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant E as PagesEdgeRouter
    participant G as PublicEdgeGuard
    participant S as SplitTestEngine
    participant K as BrandKitEngine
    participant R as RenderPageDocument
    B->>E: GET /pages/ on summit.northstar-demo.example
    E->>E: Resolve domain, redirect, published page and version
    E->>G: EvaluateRequest for GET and HEAD
    G-->>E: Allowed with client identity
    E->>E: EvaluatePageConsent and LooksLikeBot
    E->>S: Assign variant for the visitor
    E->>K: ResolveBrandKit with the pinned version ID
    E->>R: Spec, variant, brand, nonce, beacon
    R-->>E: HTML and CSP
    E-->>B: 200 HTML, CSP, Cache-Control, Vary Cookie and Origin
    E->>E: Record Page View after the response
```

The full step list, consent rules, cookie inventory and caching semantics are in the
[Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md#4-end-to-end-page-request-lifecycle).
The essentials for page authors:

- **Only `Published` pages with a current `Published` version render.** Drafts are never public.
- **The variant is assigned before rendering**, so there is no flash of original content. Bots and
  `HEAD` requests always see control and are never assigned.
- **Brand renders from the pinned snapshot only.** An unresolvable pin renders neutral defaults; it
  never follows the live kit.
- **`Cache-Control` is `private, no-store` for any personalized response** and
  `public, max-age=<CacheTTLSeconds>` only for cookie-invariant pages (`functional_only` consent, no
  split test, beacon off). `Vary: Cookie, Origin` is always sent.
- **Guard policy:** a `MJ: Public Endpoints` row with `ResourceType = 'Page'` bound to the page
  (preferred) or its domain governs CORS, framing and rate limits; otherwise `BuildDefaultPageEndpoint`
  applies (any origin may read, framing denied, 120 requests per minute per client).

### 7.1 Extension seams

`PagesEdgeRouterOptions` makes every collaborator replaceable without touching the router:

| Option | Interface | Default |
|---|---|---|
| `SplitTestAssigner` | `IPagesSplitTestAssigner` (`Assign(input, options)`) | `SplitTestEngine.Instance` |
| `BrandResolver` | `IPagesBrandResolver` (`Resolve(input)`) | `DefaultPagesBrandResolver` |
| `VisitorResolver` | `IPagesVisitorResolver` (`ResolveVisitor(input)`) | `DefaultPagesVisitorResolver` (SHA-256-hashed `mj_vk` key on an anonymous `MJ: Visitors` row) |
| `PageViewEnrichers` | `IPageViewEnricher[]` (`EnrichPageView(event, context)`) | none |
| `Guard` | `PublicEdgeGuard` | `new PublicEdgeGuard()` |
| `Registry` | `BlockRegistry` | `BlockRegistry.Default` |
| `AllowedIslandOrigins` | `readonly string[]` | none (merged with each version's list) |
| `TrustForwardedHost` | `boolean` | `MJ_PAGES_TRUST_FORWARDED_HOST` on the core mount |

An enricher adds data to a `Page View` before it is saved and must respect consent:

```typescript
import type {
    IPageViewEnricher,
    PageEngagementEventInput,
    PageViewEnrichmentContext,
} from '@memberjunction/server';

/** Copies an allowlisted hidden `campaign` field onto the page view's CampaignCode. */
export class CampaignFieldEnricher implements IPageViewEnricher {
    public EnrichPageView(event: PageEngagementEventInput, context: PageViewEnrichmentContext): void {
        if (!context.Consent.AnalyticsAllowed || event.CampaignCode) {
            return;
        }
        const campaign = context.TrackingContext?.HiddenFields?.['campaign'];
        if (campaign) {
            event.CampaignCode = campaign;
        }
    }
}
```

Hidden fields reach `PublicTrackingContext` only when their names are in the endpoint's
`HiddenFieldAllowlist`, and engagement columns are clamped to their widths when saved.

---

## 8. The composer: `@memberjunction/ng-pages` and the Pages app

![MJ Pages Composer](./assets/marketing-core/mj-pages-composer.png)

The composer is a set of Generic Angular widgets that never navigate and never import
`@angular/router`; they read and write only through their `Provider` input and announce intent
through outputs. All page logic comes from `@memberjunction/public-pages-core` — import its types
from there, not from `@memberjunction/ng-pages`.

| Component | Selector | Layer | Responsibility |
|---|---|---|---|
| `PagesWorkspaceComponent` | `<mj-pages-workspace>` | L2 | Page list, compose / versions / domains panels, sandboxed live preview with desktop and mobile widths and variant switching, draft save, publish drawer |
| `PageBlockEditorComponent` | `<mj-page-block-editor>` | L1 | Palette grouped by `BlockCategory`; add, move and remove blocks; prop inputs generated from each prop's `Kind`; variant overrides; live `ValidatePageSpec` diagnostics; `CompileBrandKitCssVariables` contrast table |
| `PageDomainsPanelComponent` | `<mj-page-domains-panel>` | L2 | `MJ: Page Domains` CRUD: normalized hostname, DNS TXT record (`_mj-pages.<hostname>` with an `mj-pages-verify=` token from `GenerateVerificationToken`), SSL mode, status, default page, redirect and response-header editors |

Workspace inputs: `Provider`, `SelectedPageID`, `ActivePanel` (`'compose' | 'versions' | 'domains'`),
`PreviewVariantKey`, `Registry`. Outputs follow the cancelable `Before*` / `After*` contract:
`SelectionChanged`, `ActivePanelChanged`, `PreviewVariantChanged`, `BeforePagePublish` (set `Cancel`
and `CancelReason` to veto), `PagePublished`, `BeforeDraftSave` / `AfterDraftSave`, `PageCreated`,
`BeforeDomainSave` / `DomainSaved`, `RecordOpenRequested`.

**Preview safety.** The preview is `RenderPageDocument` output rendered into
`<iframe sandbox="" [srcdoc]>` — no scripts, opaque origin. Only that already-sanitized output is
passed to `DomSanitizer.bypassSecurityTrustHtml`.

**The host publishes.** `PagePublished` tells the host that the user confirmed a publish; the host
performs it and calls `Refresh()`. In MJ Explorer, `PagesResourceComponent` (`mj-pages-resource`,
registered as `PagesResource`) runs the `Pages: Publish Page` action over GraphQL when that action is
installed, and otherwise falls back to `PublishPageVersionDirect(provider, user, pageID, pageVersionID)`
from `@memberjunction/ng-pages`, which implements the same algorithm through `ProviderToUse`. A
failed lookup or an installed action the provider cannot run fails without writing anything — it
never silently switches implementations.

The Pages app round-trips `?page=&panel=&variant=` through query parameters, saves its last-opened
page under `mj.pages.resource.prefs.v1` and the workspace layout under the `mj.pages.workspace.` key
prefix through `UserInfoEngine`. Its agent tools are limited to navigation, selection, preview and
refresh (plus opening the unsaved New Page form): **an agent in the Pages app can never publish, save
a draft, create a page or write a domain from the UI.**

---

## 9. Open App public pages: `@memberjunction/ng-public-host`

Open Apps can ship their own public Angular pages — a pricing page, a docs site — that render at
`/p/<slug>` in the Explorer host without starting Explorer, the auth SDK, GraphQL or metadata. The
public host and the Pages edge share one set of path rules from `@memberjunction/public-pages-core`:
`PUBLIC_PAGE_PATH_PREFIX` (`/p/`), `IsPublicPagePath`, `ParsePublicPagePath`, `IsValidPageSlug`,
`BuildLowercaseSlugPath` and `ResolvePublicMJAPIURL`, so browser and server can never disagree on what
a valid slug is.

Use MJ Pages (`MJ: Pages`, server-rendered) for marketing and conversion content that editors and
agents manage as data. Use an Open App public page when the page is application code that ships with
an app. See the [`@memberjunction/ng-public-host` README](../packages/Angular/Explorer/public-host/README.md)
for registration, sub-paths and error pages.

---

## 10. The four Core Actions

Each action is a `BasePagesAction` registered with `@RegisterClass(BaseAction, '<name>')`. They
resolve a per-request provider (never the global one), validate parameters, and return structured
results. To invoke them through the Actions framework, the matching `MJ: Actions` records must be
installed; Explorer checks for `Pages: Publish Page` before running it.

| Action | Inputs | Outputs | Behavior |
|---|---|---|---|
| `Pages: Create Page From Brief` | `Name`, `Slug`, `PageDomainID`, `ParentPageID`, `PageKind`, `PageGoal`, `RobotsPolicy`, `BrandID`, `BrandKitID`, `Layout`, `Title`, `MetaDescription`, `Configuration`, and either `Blocks` or `Brief`, plus optional `VariantOverrides` | `PageID`, `PageVersionID`, `Slug`, `SpecJSON` | Creates a `Draft` page and a first `Draft` version. A text brief becomes a hero plus a Markdown body; a structured brief (`Headline`, `Eyebrow`, `Subheadline`, `CtaLabel`, `CtaHref`, `Stats`, `Sections`, `FAQ`, `Form`, `CTA`) maps to core blocks. The spec is validated and stored sanitized; the slug is normalized and must be unique on its domain |
| `Pages: Clone Page As Split Variant` | `PageID` or `PageVersionID`, `VariantKey`, `CloneFromVariantKey`, `BlockPropOverrides`, `HiddenBlockIDs`, `ReplaceBlocks`, `VariantTitle`, `VariantMetaDescription`, `SplitTestID` | `PageVersionID`, `VariantKey`, `VersionNumber`, `SpecJSON`, `CreatedNewDraft`, `PendingSplitTestID` | Adds or replaces a variant override on the Draft (cloning a new Draft from the published version when none exists). On a live page a new `SplitTestID` is staged as `Configuration.Custom.PendingSplitTestID` and promoted only at publish |
| `Pages: Publish Page` | `PageVersionID`, or `PageID` for its newest Draft | `ResultCode`, `PageID`, `PublishedVersionID`, `VersionNumber`, `PinnedBrandKitVersionID`, `PublishedAt`, `SupersededVersionIDs`, `SplitTestID`, `PromotedSplitTestID`, `UsedTransaction`, `Warnings` | Validates and re-sanitizes, pins the brand version (a page with a brand that cannot be pinned is rejected with `BRANDKIT_PIN_FAILED`), publishes, points the page at the version, promotes a staged split test, then supersedes prior versions. Runs in one entity transaction, or a compensated sequence when the provider has none |
| `Pages: Get Page Metrics` | `PageID`, `SplitTestID`, `StartDate`, `EndDate`, `IncludeMachineEvents`, `TopN` | `Metrics`, `Views`, `Conversions`, `ConversionRate` | Aggregates `MJ: Engagement Events`: views, CTA clicks, form starts and submits, completed checkouts, conversion rate for the page's `PageGoal` (`CTA Click` counts `Page CTA`, `Form Submit` counts `Form Submit`, `Checkout Complete` counts `Checkout Complete`, `Custom` counts `Split Test Goal`), per-variant breakdown, top UTM sources and referrers. Machine events are excluded unless requested |

**Publishing is concurrency-safe.** Publications of one page are serialized in-process by a lock
shared between the action and `PublishPageVersionDirect`. Across processes, persistence-boundary
re-reads reject the loser with `STALE_PUBLICATION`. If a compensating rollback would leave the live
page inconsistent, the action fails with `ROLLBACK_RECONCILIATION_REQUIRED` and keeps the page on the
version it published, which `PublishedVersionID` names.

---

## 11. Production security and privacy checklist

**Content and rendering**

- [ ] Every block type a page uses is registered on **both** the server edge and the composer.
- [ ] Custom block `Render` functions escape every interpolated value with `EscapeHtml` /
      `EscapeAttribute`, and emit no inline `style` or `on*` attributes.
- [ ] `AllowedIslandOrigins` lists only origins you control; island modules are content-hashed and
      served with long immutable caching.
- [ ] Island `Config` contains no secrets — it is serialized into the public HTML.
- [ ] Form islands either post to an `ActionUrl` that returns 2xx only after persisting, or have a
      host listener that calls `Acknowledge()` only after the save succeeds.
- [ ] Brand palettes pass the WCAG audit (`Contrast.PassesAA`) before publish; theme overrides are
      hex colors so they can be verified.

**Domains and edge**

- [ ] Publish the `_mj-pages.<hostname>` TXT record and confirm it before moving a domain to
      `Verified` / `Active`.
- [ ] Domain `ResponseHeaders` are for non-security headers only; the edge's CSP, framing and caching
      headers always win.
- [ ] Framing is denied unless the page's `MJ: Public Endpoints` row lists `AllowedFrameDomains`.
- [ ] `MJ_PAGES_CONTEXT_USER` names a dedicated least-privilege user.
- [ ] `MJ_PAGES_TRUST_FORWARDED_HOST` is enabled only behind a proxy that overwrites
      `X-Forwarded-Host`.
- [ ] Your CDN honors origin `Cache-Control` and never caches responses that set cookies, beacons, or
      URLs with `utm_*`, click IDs or `mj_stg`.

**Privacy**

- [ ] Choose `ConsentMode` per page. Use `require_opt_in` for audiences in the EU/EEA, UK or
      Switzerland unless your deployment supplies trusted geography to the edge's guard;
      `jurisdiction_auto` cannot detect those jurisdictions without it.
- [ ] Use `functional_only` (with no split test and the beacon off) for pages that must be
      edge-cacheable and collect no analytics.
- [ ] `CookieCaptureAllowlist` names only first-party cookies you are entitled to process.
- [ ] Page-view enrichers check `Consent.AnalyticsAllowed` before adding visitor-linked data.
- [ ] `DNT` and `Sec-GPC` are honored automatically — do not re-enable analytics for those visitors
      in custom code.
- [ ] Right-to-forget requests are routed to `CoreVisitorService.ForgetVisitor` (see the
      [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)).

**Publishing and automation**

- [ ] Publishing goes through `Pages: Publish Page` or `PublishPageVersionDirect` — never by setting
      `Status` or `CurrentPublishedVersionID` directly.
- [ ] Agents that author pages use `Pages: Create Page From Brief` and
      `Pages: Clone Page As Split Variant`; publishing remains a human-approved step.
- [ ] Reports use `Pages: Get Page Metrics` with machine events excluded.

---

## 12. Related guides

- [Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md) — edge security, telemetry, caching and deployment
- [Split Tests Guide](./SPLIT_TESTS_GUIDE.md) — assignment, carryover tokens and results
- [Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md) — brand snapshots and pinning
- [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md) — visitors, consent and the engagement beacon
- [UI Layering Guide](./UI_LAYERING_GUIDE.md) — the L0 to L3 model the composer follows
- [Server Extensions Guide](./SERVER_EXTENSIONS_GUIDE.md) — where custom public routes belong
