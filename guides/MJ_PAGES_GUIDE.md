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

## Live Video Walkthrough (5:04, 1080p)

Watch a full narrated, 100% live walkthrough of **MemberJunction Web Studio** running on MJ Explorer and `PagesEdgeRouter` SSR — covering all four core primitives, native drop-in Open App widgets (`MJ Form` and `Orders Checkout`), custom entity forms, Home Dashboard widgets, how `bizapps-marketing` layers on top, and how six other Open App families reuse these primitives.

[![Watch MemberJunction Web Studio Live Demo (5:04, 1080p)](./assets/web-studio/web-studio-demo-poster.png)](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.mp4)

> **Watch / Download:** [MemberJunction-Web-Studio-Demo.mp4 (1080p, 43 MB)](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.mp4) · [WebVTT Captions](./assets/web-studio/web-studio-demo.vtt) ([CDN copy](https://github.com/MemberJunction/MJ/releases/download/docs-media-web-studio-v1/MemberJunction-Web-Studio-Demo.vtt))  
> *(Hosted as a non-latest GitHub release asset to keep git clones lean.)*

| Time | Chapter |
|---|---|
| `00:00` | MemberJunction Web Studio — Core Digital Experience Primitives |
| `00:18` | Brand Kits & Custom Entity Form |
| `00:53` | Pages Composer & `MJ: Page Widget Types` Registry (`MJ Form` & `Orders Checkout`) |
| `01:40` | Live Public SSR Page — Hydrated Form & Checkout |
| `02:17` | Split Tests — 6-Arm Thompson Sampling & Custom Entity Form |
| `03:03` | Visitors — Live Engagement Stream & Inspector |
| `03:27` | Drop-In Home Dashboard Widgets |
| `03:48` | How `bizapps-marketing` Layers Over Web Studio |
| `04:24` | Downstream Open App Reuse & Closing |

<details>
<summary>Preview all 12 demo keyframes (4×3 contact sheet)</summary>

![MemberJunction Web Studio Demo Keyframes](./assets/web-studio/web-studio-demo-contact-sheet.png)

</details>

| Package | Layer | Role |
|---|---|---|
| `@memberjunction/public-pages-core` (`packages/PublicPagesCore/`) | L0 runtime | Zero-dependency page AST, validation, sanitization, block registry, brand CSS, SSR renderer, CSP, path helpers. Runs on the server, in the browser and in tests |
| `@memberjunction/server` — `PagesEdgeRouter` and the `Pages:` actions (`packages/MJServer/src/pages/`) | Server shell | SSR edge on MJAPI and the four Core Actions |
| `@memberjunction/ng-pages` (`packages/Angular/Generic/pages/`) | L1 + L2 widgets | Composer workspace, block editor with WCAG audit, domain management, direct publisher |
| `PagesResourceComponent` in [`@memberjunction/ng-dashboards`](../packages/Angular/Explorer/dashboards/README.md) | L3 surface | The Pages resource in MJ Explorer, registered as `PagesResource` and seeded as the default **Pages** tab of the **Web Studio** application (`Pages`, `Brand Kits`, `Split Tests`, `Visitors` in `metadata/applications/.web-studio-application.json`) |
| [`@memberjunction/ng-public-host`](../packages/Angular/Explorer/public-host/README.md) | L3 browser shell | Hosts Open App public pages at `/p/<slug>` using the same L0 path helpers |

Entity classes live in [`@memberjunction/core-entities`](../packages/MJCoreEntities/readme.md):
`MJ: Pages`, `MJ: Page Versions`, `MJ: Page Domains`, plus `MJ: Public Endpoints`,
`MJ: Engagement Events`, `MJ: Brand Kit Versions` and `MJ: Split Tests` / `MJ: Split Test Variants`
which Pages references.

![Live SSR Public Page rendered by PagesEdgeRouter with hydrated Form island](./assets/web-studio/web-studio-public-page-ssr.png)

---

## Contents

1. [Data model and lifecycle](#1-data-model-and-lifecycle)
2. [The page specification (`IPageSpec`)](#2-the-page-specification-ipagespec)
3. [Validation and sanitization](#3-validation-and-sanitization)
4. [The block registry](#4-the-block-registry)
5. [Brand tokens and the WCAG audit](#5-brand-tokens-and-the-wcag-audit)
6. [Rendering, CSP and islands](#6-rendering-csp-and-islands)
7. [The SSR edge: `PagesEdgeRouter`](#7-the-ssr-edge-pagesedgerouter)
8. [The composer: `@memberjunction/ng-pages` and Web Studio](#8-the-composer-memberjunctionng-pages-and-web-studio)
9. [Open App public pages: `@memberjunction/ng-public-host`](#9-open-app-public-pages-memberjunctionng-public-host)
10. [The four Core Actions](#10-the-four-core-actions)
11. [Production security and privacy checklist](#11-production-security-and-privacy-checklist)
12. [Related guides](#12-related-guides)

---

## 1. Data model and lifecycle

```mermaid
erDiagram
    PAGE_DOMAIN |o--o{ PAGE : "PageDomainID (optional)"
    PAGE_DOMAIN |o--o| PAGE : "DefaultPageID"
    PAGE |o--o{ PAGE : "ParentPageID (optional microsite parent)"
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
                CtaHref: '#mjp-block-register',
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

Core blocks render with the element ID `mjp-block-<block ID>`, so an in-page anchor to the block
with `ID: 'register'` is `#mjp-block-register`, not `#register`.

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
| Variants | An invalid variant key is an error (`VARIANT_KEY_INVALID`) and the override is skipped. An override that names a block ID not on the page (in `BlockPropOverrides` or `HiddenBlockIDs`) is only a **warning** (`VARIANT_BLOCK_UNKNOWN`) — the spec stays valid, so check warnings before publishing |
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

Registering a single type or alias that already resolves to a different block **throws and leaves
the registry untouched for that registration** unless `{ AllowOverride: true }` is passed; an alias
may never shadow another block's canonical type. `RegisterPlugin` is not atomic: it registers the
plugin's blocks and then its aliases one at a time, so when a later entry throws, the entries before
it stay registered. Validate a plugin against a copy (`BlockRegistry.Default.Clone()`) before
registering it on a shared registry, and use a clone for an isolated registry in tests.

The browser and the server hold **separate** registries — the composer's `BlockRegistry.Default` in
the browser bundle and the edge's in MJAPI. Register every plugin independently on each tier that
renders or edits pages; otherwise the server rejects blocks the editor offered
(`BLOCK_TYPE_UNKNOWN`).

### 4.2 Microsites

A microsite is a tree of pages linked by `ParentPageID` on one domain. Slugs are unique per domain,
and the edge resolves a path as follows:

- **The first segment is looked up by slug alone**, with no parent constraint. `/speakers` therefore
  resolves a page whose slug is `speakers` even when it is a child of `summit-2027` — every page in
  the tree is reachable at its bare slug.
- **Each later segment must be a child of the segment before it** (adjacent-parent check), so
  `/summit-2027/speakers` resolves only when `speakers.ParentPageID` is the `summit-2027` page, and
  `/agenda-2027/speakers` is a 404.

`BuildMicrositeNavigation` compiles the tree into navigation nodes with `Active` / `InActiveTrail`
flags (depth capped at `MAX_NAVIGATION_DEPTH`), using a UUID-safe comparer by default. Two details of
its input contract matter:

- **`IsPublished` must be mapped explicitly.** Only an explicit `false` hides a page; an input with
  `IsPublished` left undefined is treated as published unless you pass `IncludeUnpublished`.
- **Each node's `Href` is `BasePath` plus the page's own slug** (`/speakers`), never the full parent
  path. That works because of the bare-slug resolution above.

```typescript
import { UUIDsEqual } from '@memberjunction/global';
import type { MJPageEntity } from '@memberjunction/core-entities';
import {
    BuildMicrositeNavigation,
    type MicrositeNavigationNode,
    type MicrositePageInput,
} from '@memberjunction/public-pages-core';

/** Maps page rows to navigation input, deciding `IsPublished` explicitly (undefined counts as published). */
function toNavigationInput(page: MJPageEntity): MicrositePageInput {
    return {
        ID: page.ID,
        Slug: page.Slug,
        Label: page.Name,
        ParentPageID: page.ParentPageID,
        IsPublished: page.Status === 'Published' && page.CurrentPublishedVersionID !== null,
    };
}

export function BuildSummitNavigation(pages: readonly MJPageEntity[], currentPageID: string, rootPageID: string): MicrositeNavigationNode[] {
    return BuildMicrositeNavigation(pages.map(toNavigationInput), {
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
(radius, button shape, density) into safe custom properties and a contrast report. `WebTokens` may
also carry logo and favicon `MJ: Files` IDs, but the compiler emits no CSS variable for them — a
block that shows a logo reads the file ID itself.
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
[Brand Kits & Brands Guide](./BRAND_KITS_AND_BRANDS_GUIDE.md)) through the edge's
`DefaultPagesBrandResolver`. Which brand a version renders with depends on its pin:

| Published version | Renders with |
|---|---|
| Has a `PinnedBrandKitVersionID` that resolves | That immutable `MJ: Brand Kit Versions` snapshot only |
| Has a `PinnedBrandKitVersionID` that **cannot** be resolved | Neutral default tokens (the failure is logged). It never falls back to the live kit |
| Has **no** pin (published before pinning existed, or published while the page had no brand that was set later) | The page's **current** branding: `BrandKitID`, else `BrandID`'s kit, resolved through the engine's follow-latest rules. Later kit edits and publications change how such a page looks |
| No pin, no `BrandKitID`, no `BrandID` | Neutral default tokens |

Republish an unpinned page through `Pages: Publish Page` to give it a pin.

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
arm with no override). Only `AssignedVariantKey` is stamped — on `<body data-variant-key>` and on the
beacon element — so control traffic is attributed; `AppliedVariantKey` is returned on the result
for the caller and never written into the markup.

### 6.2 The page CSP

`BuildPageCspHeader` (used by `RenderPageDocument`) emits:

| Directive | Value |
|---|---|
| `default-src` | `'none'` |
| `script-src` | `'nonce-…' 'strict-dynamic'` plus validated island origins |
| `style-src` | `'nonce-…'` only |
| `img-src` | `'self' https: data:` plus any extra image origins (`ImageOrigins`) |
| `font-src` | `'self' https: data:` (extra image origins are **not** added here) |
| `connect-src` | `'self'`, island origins, extra connect origins (the edge adds the beacon origin) |
| `frame-src` | island origins, otherwise `'none'` |
| `form-action` | `'self'` plus island origins |
| `frame-ancestors` | From the endpoint's `AllowedFrameDomains`; `'none'` when empty |
| `base-uri`, `object-src` | `'none'` |
| `manifest-src` | `'self'` |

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
| any | The module is imported; an exported `mount(el, ctx)` or `hydrate(el, ctx)` owns the island, else the `data-island-component` element is awaited (`ISLAND_DEFINE_TIMEOUT_MS`, 8 s) and mounted, else — a module with neither a mount export nor a component tag — the built-in adapter for the island kind runs | — |
| `form` | | A native form from `Config.Fields` (or Name and Email, up to `MAX_NATIVE_FORM_FIELDS`). Submits JSON to `ActionUrl` (same origin or an allowed island origin), or raises the cancelable `mj-page-island-submit` event. Success only after a 2xx or a host `Acknowledge()`; then emits `mj-page-form-submit` and sends the `Form Submit` beacon |
| `checkout` | | Summary card from `Config.Plan` / `Price` / `Summary`, CTA emits `mj-page-checkout-start` and the `Checkout Start` beacon |
| `widget` | | Disclosure button (`aria-expanded`) and panel; `Widget Open` beacon |
| `custom` | | Mounts `data-island-component` once defined (`CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS`), or immediately with `FallbackText` visible; with neither, `error` and Retry |

Island DOM is built with `textContent` and `setAttribute` only — island `Config` is untrusted and
must never contain secrets. `IsIslandSourceAllowed` decides whether a `Src` survives render:

- A **root-relative** URL (`/islands/countdown.js`) is always allowed — it loads from the page's own
  origin. A protocol-relative `//host/...` URL is not root-relative and is treated as absolute.
- An **absolute** URL is kept only when its exact origin is in the effective `AllowedIslandOrigins`
  (the edge's option merged with the version's list). Otherwise the `Src` is dropped and the island
  falls back to the built-in adapter for its kind.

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
`CreatePagesEdgeRouter`. Every request runs on a fresh isolated provider (`CreateIsolatedProvider`)
as one read principal, resolved by the server's principal ladder (`ResolveConfiguredPrincipal`):

1. The **active** user whose `Name`, then whose `Email`, matches `MJ_PAGES_CONTEXT_USER`
   (case-insensitive; deactivated matches are skipped).
2. When the setting is unset or matches no active user: the **active system user**.
3. Otherwise: the **lowest-ID active `Owner`** user.

A value that is **set** but matches no active user is logged once, on the first request that
resolves the principal (`[Pages] Configured user ... falling back to ...`), and the edge keeps serving
as the fallback principal — which is far more privileged than a dedicated public-page user. An
**unset** value is treated as "no preference": the edge falls back to the system user (or an Owner)
**silently, with no log line**. The absence of a warning therefore does not prove the setting is in
effect — confirm the effective principal before going live. The edge answers **`503` only when the
whole ladder resolves no user** (for page HTML and for a well-formed beacon payload). A failed domain,
page, version or `MJ: Public Endpoints` lookup, or an unusable published spec, is a `500`.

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
    E->>E: Resolve principal, domain, redirect, published page and version
    E->>E: Resolve page or domain endpoint, else BuildDefaultPageEndpoint
    E->>G: EvaluateRequest for GET and HEAD
    G-->>E: Allowed with client identity
    E->>E: EvaluatePageConsent and LooksLikeBot
    E->>S: Assign variant for the visitor
    E->>K: Resolve pinned version, or live kit when unpinned
    E->>R: Spec, variant, brand, nonce, beacon
    R-->>E: HTML and CSP
    E-->>B: 200 HTML, CSP, Cache-Control, Vary Cookie and Origin
    E->>E: Attempt Page View write after the response
```

The full step list, consent rules, cookie inventory and caching semantics are in the
[Public-Facing Architecture Guide](./PUBLIC_FACING_ARCHITECTURE_GUIDE.md#4-end-to-end-page-request-lifecycle).
The essentials for page authors:

- **Only `Published` pages with a current `Published` version render.** Drafts are never public.
- **The variant is assigned before rendering**, so there is no flash of original content. Bots always
  see control and are never assigned. `HEAD` requests never assign or record exposure: a human
  `HEAD` reuses the visitor's existing assignment cookie (`mj_stv`) when there is one, else control.
- **Brand follows the version's pin** (see [section 5](#5-brand-tokens-and-the-wcag-audit)): a
  resolvable pin renders that snapshot, a broken pin renders neutral defaults and never the live
  kit, and an unpinned version follows the page's current `BrandKitID` / `BrandID`.
- **`Cache-Control` is `private, no-store` for any personalized response.** A cookie-invariant page
  (`functional_only` consent, no split test, beacon off) gets `public, max-age=<CacheTTLSeconds>`
  when the version sets a positive TTL, else `no-cache`. `Vary: Cookie, Origin` is always sent.

### Guard policies: page HTML and the beacon are governed separately

| Request | Endpoint policy | Guard options |
|---|---|---|
| Page HTML (`GET` / `HEAD`) | The `MJ: Public Endpoints` row with `ResourceType = 'Page'` bound to the page, else one bound to its domain, else `BuildDefaultPageEndpoint(page)`. This policy governs CORS, `frame-ancestors` and the rate limit | `AllowedMethods: ['GET', 'HEAD']`, `SkipWriteBotChecks: true` |
| Beacon (`POST /pages/_beacon`) | **Always** `BuildDefaultPageEndpoint(page)` — an endpoint row bound to the page or domain does **not** apply to the beacon | `AllowedMethods: ['POST']`, `SkipWriteBotChecks: true`; machine user agents and visitors without analytics consent get `204` and nothing is recorded |

`BuildDefaultPageEndpoint` allows any origin, denies framing, requires no Turnstile and allows 120
requests per minute per client (`DEFAULT_PAGE_RATE_LIMIT`). Tightening a page's `MJ: Public
Endpoints` row therefore tightens its HTML but not its beacon; protect the beacon path at your proxy
or WAF if it needs stricter limits.

### Engagement persistence: verify before relying on metrics

The edge writes its `Page View` (after the response) and each accepted beacon event with an ordinary
entity `Save()` on `MJ: Engagement Events`. The shipped entity metadata sets **`AllowCreateAPI:
false`** on `MJ: Engagement Events`, and the database provider refuses an ordinary create for such an
entity. With that metadata, the edge's built-in event writes are **not persisted** — each failure is
logged and the HTML response is unaffected — and the edge offers no seam that replaces its writer.

The same restriction affects split-tested pages. The default assigner calls `SplitTestEngine.Assign`
with `RecordExposureImmediately` set for `GET` requests, so every non-holdout assignment — new or
returning — records an exposure, which writes a `Split Test Expose` event through the same create
path. When that write is refused, the assignment
call fails and the edge falls back to the visitor's assignment cookie, else control, for that request.

Before relying on `Pages: Get Page Metrics` or split-test results:

- Confirm, on the deployed metadata, that a test visit actually produces `MJ: Engagement Events` rows
  (a query or `Pages: Get Page Metrics` for the page) and that the MJAPI log shows no engagement
  save failures.
- Persist telemetry through the supported engagement ingestion pipeline
  (`EngagementEventService.EnqueueEvent` → the `engagement.ingest` work queue → its parameterized
  insert; see the [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)).
- For split tests, supply a `SplitTestAssigner` (see [7.1](#71-extension-seams)) that assigns with
  `RecordExposureImmediately: false`, then calls `SplitTestEngine.RecordExposure` with
  `EmitEngagementEvent: false`, and enqueues the `Split Test Expose` event through that ingestion path
  **only when** the result reports `Recorded: true`. The `RecordExposure` call is not optional: it is
  what increments the assignment's `ExposureCount`, and snapshot denominators for non-holdout arms
  count only assignments with `ExposureCount > 0`. An exposure that exists only as an engagement event
  leaves the visitor out of every result. A refused or failed exposure then never holds a visitor on
  control, because the assignment has already returned.

```typescript
import { LogError } from '@memberjunction/core';
import { EngagementEventService, type IPagesSplitTestAssigner } from '@memberjunction/server';
import {
    SplitTestEngine,
    type AssignSubjectInput,
    type AssignSubjectResult,
    type SplitTestExecutionOptions,
} from '@memberjunction/split-tests';

/**
 * Assigns without the built-in exposure write, records the exposure on the assignment row (so
 * ExposureCount feeds snapshot denominators), and enqueues the exposure event through the
 * engagement ingestion pipeline only when an exposure was actually recorded.
 */
export class IngestedExposureSplitTestAssigner implements IPagesSplitTestAssigner {
    public async Assign(input: AssignSubjectInput, options: SplitTestExecutionOptions): Promise<AssignSubjectResult> {
        const engine = SplitTestEngine.Instance;
        const assignment = await engine.Assign({ ...input, RecordExposureImmediately: false }, options);
        if (input.RecordExposureImmediately === true && assignment.AssignmentID) {
            await this.recordExposure(engine, input, assignment, options);
        }
        return assignment;
    }

    private async recordExposure(
        engine: SplitTestEngine,
        input: AssignSubjectInput,
        assignment: AssignSubjectResult,
        options: SplitTestExecutionOptions,
    ): Promise<void> {
        const channel = input.ExposureChannel ?? 'Web';
        try {
            const exposure = await engine.RecordExposure(
                {
                    AssignmentID: assignment.AssignmentID,
                    Channel: channel,
                    IsMachineEvent: input.IsMachineEvent === true,
                    EmitEngagementEvent: false, // increments ExposureCount; skips the refused entity write
                },
                options,
            );
            if (!exposure.Recorded) {
                return; // SkipReason LifecycleNotRunning, Holdout or MachineEvent: no exposure, no event
            }
            const queued = EngagementEventService.Instance.EnqueueEvent({
                EventType: 'Split Test Expose',
                Channel: channel,
                VisitorID: input.Subject.VisitorID ?? null,
                SplitTestID: exposure.SplitTestID,
                SplitTestVariantID: exposure.SplitTestVariantID,
                IsMachineEvent: false,
                OccurredAt: exposure.LastExposedAt ?? options.Now ?? new Date(),
            });
            if (!queued.Accepted) {
                LogError(`[Pages] Exposure event for assignment ${assignment.AssignmentID} dropped: ${queued.DroppedReason ?? 'unknown'}`);
            }
        } catch (error) {
            // The assignment already succeeded: keep the visitor on their arm instead of falling back to control.
            LogError(`[Pages] Exposure for assignment ${assignment.AssignmentID} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
```

`AssignmentID` is empty when the engine served an arm without persisting an assignment, so there is
nothing to expose. The ingestion worker re-applies the visitor's consent and erasure state before it
persists, so an enqueued event can still be skipped — read the rows back to verify.

### Consent and split tests: gate the visitor, not the assigner

On a split-tested page the edge resolves a visitor for every human `GET` — even when analytics is
denied by consent mode, `DNT` or `Sec-GPC` — and only then calls the `SplitTestAssigner` with that
`VisitorID`. The default `DefaultPagesVisitorResolver` looks up the `mj_vk` key, creates an
`MJ: Visitors` row for a key it has not seen, and mints a new key (and `mj_vk` cookie) when functional
cookies are allowed. `AssignSubjectInput` carries no consent decision, so a custom assigner can
neither see the denial nor undo the visitor that already exists.

The seam that can prevent it is the `VisitorResolver`. Its `PageVisitorResolutionInput` carries
`AnalyticsAllowed`; return `{ VisitorID: null, VisitorKeyToSet: null }` **before any lookup or
creation** when it is `false`:

```typescript
import {
    DefaultPagesVisitorResolver,
    type IPagesVisitorResolver,
    type PageVisitorResolution,
    type PageVisitorResolutionInput,
} from '@memberjunction/server';

/** Refuses visitor identity, and every cookie that carries it, when analytics is denied. */
export class ConsentAwarePagesVisitorResolver implements IPagesVisitorResolver {
    private readonly inner: IPagesVisitorResolver = new DefaultPagesVisitorResolver();

    public async ResolveVisitor(input: PageVisitorResolutionInput): Promise<PageVisitorResolution> {
        if (!input.AnalyticsAllowed) {
            return { VisitorID: null, VisitorKeyToSet: null }; // no lookup, no MJ: Visitors row, no mj_vk
        }
        return this.inner.ResolveVisitor(input);
    }
}
```

With no visitor, the edge skips the assigner entirely: it serves the arm in an existing `mj_stv`
cookie, else control, persists no assignment or exposure, and sets no `mj_vk`, `mj_stv` or `mj_ps`
cookie (cookies an earlier visit set are not deleted). The alternative is to run no split test on
pages that serve such traffic. The built-in `/pages` mount accepts no options, so pass the resolver
to an edge you mount yourself — `CreatePagesEdgeRouter({ VisitorResolver: new
ConsentAwarePagesVisitorResolver() })` on a path of your own, with your page hostnames routed to it.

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

## 8. The composer: `@memberjunction/ng-pages` and Web Studio

![Web Studio Pages composer in MJ Explorer](./assets/web-studio/web-studio-pages-composer.png)

*The **Web Studio** application (`Pages`, `Brand Kits`, `Split Tests`, `Visitors`) in MJ Explorer showing `Summit 2027 Landing` — resizable/collapsible page list rail, 7-block spec editor, variant selector, validation summary, and resizable sandboxed live preview.*

![Web Studio Pages composer with MJ Form interactive widget block configured](./assets/page-widget-types/01-pages-composer-mj-form-widget.png)

*Configuring an `MJ Form` widget block inside `<mj-pages-workspace>` using the `MJ: Page Widget Types` registry.*

![Web Studio Pages composer with Orders Checkout interactive widget block configured](./assets/page-widget-types/02-pages-composer-orders-checkout-widget.png)

*Configuring an `Orders Checkout` widget block alongside live sanitized HTML preview.*

![Live SSR Public Page with hydrated MJ Form and Orders Checkout widget islands](./assets/page-widget-types/03-ssr-live-form-and-checkout-widgets.png)

*Server-rendered public page served by `PagesEdgeRouter` with live hydrated `MJ Form` and `Orders Checkout` islands under per-request nonce CSP.*

The composer is a set of Generic Angular widgets that never navigate and never import
`@angular/router`; they read and write only through their `Provider` input and announce intent
through outputs. All page logic comes from `@memberjunction/public-pages-core` — import its types
from there, not from `@memberjunction/ng-pages`.

| Component | Selector | Layer | Responsibility |
|---|---|---|---|
| `PagesWorkspaceComponent` | `<mj-pages-workspace>` | L2 | Page list, compose / versions / domains panels, sandboxed live preview with desktop and mobile widths and variant switching, draft save, publish drawer |
| `PageBlockEditorComponent` | `<mj-page-block-editor>` | L1 | Palette grouped by `BlockCategory`; add, move and remove blocks; prop inputs generated from each prop's `Kind`; variant overrides; live `ValidatePageSpec` diagnostics; `CompileBrandKitCssVariables` contrast table |
| `PageDomainsPanelComponent` | `<mj-page-domains-panel>` | L2 | Create and edit `MJ: Page Domains` and move them through their status lifecycle (including `Disabled`): normalized hostname, DNS TXT record (`_mj-pages.<hostname>` with an `mj-pages-verify=` token from `GenerateVerificationToken`), SSL mode, default page, redirect and response-header editors. It offers no delete; disable a domain to stop serving it |

Workspace inputs: `Provider`, `SelectedPageID`, `ActivePanel` (`'compose' | 'versions' | 'domains'`),
`PreviewVariantKey`, `Registry`. Outputs follow the cancelable `Before*` / `After*` contract:
`SelectionChanged`, `ActivePanelChanged`, `PreviewVariantChanged`, `BeforePagePublish` (set `Cancel`
and `CancelReason` to veto), `PagePublished`, `BeforeDraftSave` / `AfterDraftSave`, `PageCreated`,
`BeforeDomainSave` / `DomainSaved`, `RecordOpenRequested`.

**Preview safety.** The preview is `RenderPageDocument` output rendered into
`<iframe sandbox="" [srcdoc]>` — no scripts, opaque origin. Only that already-sanitized output is
passed to `DomSanitizer.bypassSecurityTrustHtml`.

**The host publishes.** `PagePublished` tells the host that the user confirmed a publish; the host
performs it and then reports back. A host that embeds the workspace follows this contract:

1. **While publishing**, bind the version ID to the workspace's `PublishingVersionID` input. The
   workspace disables every publish trigger and refuses saves onto that version until it is cleared.
2. **When the publish ends — on every outcome**, success or failure, and whichever page the workspace
   now shows — call `NotifyPublicationSettled({ PageID, VersionID, Outcome })` with a
   `PagePublicationOutcome`: `published`, `reconciliation-required` (the publish failed but left a
   version `Published`; pass the `PublishedVersionID` the result names), `stale` (`STALE_PUBLICATION`)
   or `failed`. The workspace marks that version publish-uncertain, refuses saves onto its cached
   Draft until a fresh read confirms its status, and reloads the selected page (beneath unsaved edits
   when there are any) or marks another page stale.
3. **Then update the UI** only when the workspace still shows that page: `ShowPublishReconcile` when
   unsaved edits held back the reload of a live outcome, and `ShowPublishOutcome` for the message and
   warnings. Clear `PublishingVersionID` last.

In MJ Explorer, `PagesResourceComponent` (`mj-pages-resource`, registered as `PagesResource`)
implements this contract. It runs the `Pages: Publish Page` action over GraphQL when that action is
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
| `Pages: Publish Page` | `PageVersionID`, or `PageID` for its newest Draft | `ResultCode`, `PageID`, `PublishedVersionID`, `VersionNumber`, `PinnedBrandKitVersionID`, `PublishedAt`, `SupersededVersionIDs`, `SplitTestID`, `PromotedSplitTestID`, `UsedTransaction`, `Warnings` | Validates and re-sanitizes, pins the brand version (a page with a brand that cannot be pinned is rejected with `BRANDKIT_PIN_FAILED`), publishes, points the page at the version, promotes a staged split test, then supersedes prior versions. The page writes run in one entity transaction, or a compensated sequence when the provider has none. Pinning happens **before** that write boundary: when the page's kit has never been published, it is published once (`PublishBrandKitVersion`, reported as a warning) — and that Brand Kit version stays published even if the page publication then fails |
| `Pages: Get Page Metrics` | `PageID`, `SplitTestID`, `StartDate`, `EndDate`, `IncludeMachineEvents`, `TopN` | `Metrics`, `Views`, `Conversions`, `ConversionRate` | Aggregates `MJ: Engagement Events`: views, CTA clicks, form starts and submits, completed checkouts, conversion rate for the page's `PageGoal` (`CTA Click` counts `Page CTA`, `Form Submit` counts `Form Submit`, `Checkout Complete` counts `Checkout Complete`, `Custom` counts `Split Test Goal`), per-variant breakdown, top UTM sources and referrers. Machine events are excluded unless requested. It reads only persisted rows — see [Engagement persistence](#engagement-persistence-verify-before-relying-on-metrics) |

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
- [ ] `MJ_PAGES_CONTEXT_USER` is **set** in the MJAPI process environment and names an **active**,
      dedicated least-privilege user, and the log after the first page request shows no
      `[Pages] Configured user ... falling back` error. Check both: a misspelled or inactive value
      logs that error, but an **unset** value logs nothing — and in either case the edge runs as the
      system user or an `Owner`.
- [ ] The beacon is governed by `BuildDefaultPageEndpoint`, not your `MJ: Public Endpoints` row;
      rate-limit `/pages/_beacon` at the proxy if the default 120 requests per minute is too loose.
- [ ] A test visit produces persisted `MJ: Engagement Events` rows on the deployed metadata, or
      telemetry goes through the engagement ingestion pipeline instead (see
      [Engagement persistence](#engagement-persistence-verify-before-relying-on-metrics)).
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
- [ ] `DNT: 1` and `Sec-GPC: 1` turn analytics off for the request (no visitor-linked page view,
      session, attribution or beacon) — do not re-enable analytics for those visitors in custom code.
      They do **not** stop split-test processing: on a split-tested page the edge still reads an
      existing `mj_vk` key, or mints one unless the `mj_consent` cookie is `none`, resolves (or
      creates) an `MJ: Visitors` row and assigns a variant. Where visitor-linked processing is prohibited, use
      no split test on that page or supply a consent-aware `VisitorResolver` that returns no visitor
      and no cookie when `AnalyticsAllowed` is `false` (see
      [Consent and split tests](#consent-and-split-tests-gate-the-visitor-not-the-assigner)). A custom
      `SplitTestAssigner` cannot do this: the visitor is resolved before the assigner runs.
- [ ] **Coordinate the two visitor identities.** The Pages edge keys visitors by its own `mj_vk`
      cookie; the engagement beacon and `CoreVisitorService` use `mj_vid`. Both store a SHA-256
      `VisitorKeyHash` on `MJ: Visitors`, but they are separate cookies, so the same browser holds
      two unrelated visitor rows until your integration merges them.
- [ ] **The edge only reads the `mj_consent` cookie** (`all`, `analytics`, `functional` or `none`) —
      nothing in Pages sets it. Your consent banner must write it, first-party, on every host that
      serves pages.
- [ ] **Erasure covers both identities.** Route right-to-forget requests to
      `CoreVisitorService.ForgetVisitor` (see the
      [Visitors & Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)) for the
      `mj_vid` visitor **and** the `mj_vk` visitor (`RawVisitorKey` or `VisitorID`), and expire the
      `mj_vk`, `mj_stv` and `mj_ps` cookies. The default Pages visitor resolver does not check a
      visitor's `IsErased` or `TrackingConsentState`: a browser that still presents an erased
      `mj_vk` is linked to the erased row again. Clear the cookie, or supply a `VisitorResolver`
      that refuses erased visitors.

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
- [App Color Architecture](./APP_COLOR_ARCHITECTURE.md) — semantic design tokens and theme architecture
- [`packages/Angular/Generic/pages/README.md`](../packages/Angular/Generic/pages/README.md) — Angular page composer and renderer widgets
