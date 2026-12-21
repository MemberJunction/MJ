# @memberjunction/public-pages-core

Zero-dependency **L0** library behind MJ Pages. The same code runs on the server (MJServer's
`PagesEdgeRouter` SSR edge and the `Pages:` Core Actions), in the browser (`@memberjunction/ng-pages`
composer widgets), and in `@memberjunction/ng-public-host`.

It has **no runtime dependencies** — no Angular, no `@memberjunction/*` — and is side-effect free,
so bundlers tree-shake it down to what a caller uses.

## What's inside

| Area | Exports |
|---|---|
| Typed page AST | `IPageSpec`, `IPageBlock`, `IPageVariantOverride`, `IPageConfiguration`, `IPageDomainConfiguration`, `IPageVersionConfiguration`, `IBrandKitStyleInput`, `IBrandWebTokensInput`, `PageJsonValue`, `PageJsonObject` |
| Validation + sanitization | `ValidatePageSpec`, `SanitizePageSpec`, `ParseAndSanitizePageSpec`, `SanitizeRichTextHtml`, `SanitizeUrl`, `SerializeJsonForScript`, `RenderMarkdownToHtml` |
| Block registry | `BlockRegistry` (`BlockRegistry.Default`), `CreateDefaultBlockRegistry`, `CORE_BLOCK_TYPES`, `IBlockDefinition`, `IBlockPlugin`, `BuildMicrositeNavigation` |
| BrandKit CSS | `CompileBrandKitCssVariables`, `ContrastRatio`, `FormatContrastRatio`, `RelativeLuminance`, `PickAccessibleForeground` |
| SSR | `RenderPageDocument`, `RenderPageBody`, `ApplyVariantOverrides`, `BuildPageCspHeader`, `GenerateCspNonce` |
| Paths + URLs | `PUBLIC_PAGE_PATH_PREFIX`, `ParsePublicPagePath`, `IsPublicPagePath`, `BuildLowercaseSlugPath`, `IsValidPageSlug`, `NormalizePageSlug`, `ResolvePublicMJAPIURL`, `BuildLoginScreenURL`, `BuildSignInURL`, `NormalizePageHostname` |

## Core blocks

Twelve blocks ship pre-registered, each with a typed prop schema and aliases:

`hero` (`HeroBanner`), `split-feature`, `stats`, `rich-text` (HTML or Markdown), `faq`, `cta`, `nav`,
`footer`, and four lazy islands — `form-embed` (`FormEmbed`), `checkout-embed` (`CheckoutEmbed`),
`widget-embed`, `custom-island`.

Open Apps add their own:

```ts
import { BlockRegistry, EscapeHtml, type IBlockPlugin } from '@memberjunction/public-pages-core';

const plugin: IBlockPlugin = {
    Name: 'Events',
    Blocks: [{
        Type: 'speaker-grid',
        DisplayName: 'Speaker Grid',
        Category: 'content',
        Props: { Speakers: { Kind: 'string-list', Required: true } },
        Render: (ctx) => `<section>${(ctx.Props['Speakers'] as string[]).map((s) => `<p>${EscapeHtml(s)}</p>`).join('')}</section>`,
    }],
    Aliases: { Tickets: 'checkout-embed' },
};
BlockRegistry.Default.RegisterPlugin(plugin);
```

Type names and aliases share one case- and separator-insensitive namespace. Registering a type or
alias that already resolves to a different block throws (the registry is left untouched) unless
`{ AllowOverride: true }` is passed; an alias may never shadow another block's canonical type.

## Rendering a page

```ts
import { RenderPageDocument } from '@memberjunction/public-pages-core';

const doc = RenderPageDocument({
    Spec: spec,                       // IPageSpec (sanitized internally)
    Title: 'Spring Gala',
    VariantKey: 'B',                  // split-test arm assigned BEFORE rendering
    Nonce: perRequestNonce,           // or omit to generate one
    Brand: { Style, WebTokens },      // pinned BrandKit version tokens
    Seo: { CanonicalURL, RobotsPolicy: 'Index, Follow' },
    AllowedIslandOrigins: ['https://islands.example.org'],
});
res.setHeader('Content-Security-Policy', doc.ContentSecurityPolicy);
res.send(doc.Html);
```

The document contains only the visitor's variant (no other arms, no `VariantOverrides`), a single
nonce-protected `<style>`, nonce-protected JSON-LD, semantic block markup with no inline `style`
attributes, `<mj-page-island data-island-lazy="intersection">` placeholders, and — only when islands
or a consented beacon are present — one nonce-protected module bootstrapper.

`VariantKey` is reported back as `AssignedVariantKey` and stamped on `<body data-variant-key>` and
the beacon (with `Beacon.VariantID` / `Beacon.SplitTestID`) even when the spec has no override for
it, so control-arm traffic is attributed; `AppliedVariantKey` is the override that was merged.

### Islands

The bootstrapper hydrates each `<mj-page-island>` when it scrolls into view and always ends in
`data-island-state="hydrated"` (fallback removed) or `"error"` (`role="alert"` + **Try again**):

| Island | `data-island-src` set (allowlisted) | No src — built-in adapter |
|---|---|---|
| any | `import()`s the module; an exported `mount(el, ctx)` / `hydrate(el, ctx)` owns the island, else `data-island-component` is awaited (`customElements.whenDefined`, `ISLAND_DEFINE_TIMEOUT_MS`) and mounted, else the built-in adapter runs | — |
| `form` | | `<form class="mjp-island-form" data-form-key>` from `Config.Fields` (or Name + Email). Submit → JSON POST to `ActionUrl` (same-origin or allowed island origin), or — with no `ActionUrl` — the cancelable `mj-page-island-submit` event for a host integration (see below). Success only after a 2xx or a host `Acknowledge()`; then the form locks, shows `SuccessMessage`, emits `mj-page-form-submit`, and sends the `Form Submit` beacon |
| `checkout` | | Summary card (`Config.Plan` / `Price` / `Summary`) + CTA → `mj-page-checkout-start` event + `Checkout Start` beacon |
| `widget` | | Disclosure button (`aria-expanded`) + panel → `Widget Open` beacon |
| `custom` | | Mounts `data-island-component` once it is defined (bounded by `CUSTOM_ELEMENT_UPGRADE_TIMEOUT_MS`), or immediately with the block's `FallbackText` visible when supplied; with neither a definition nor fallback text → `error` + Retry |

Island DOM is built with `textContent`/`setAttribute` only (config is untrusted).

#### Form submission contract

A native form never reports a submission it cannot prove was received. With an `ActionUrl`, only a
2xx response confirms. Without one, the host page must claim the cancelable `mj-page-island-submit`
event (`PAGE_ISLAND_SUBMIT_EVENT`, detail `PageIslandSubmitDetail`) and acknowledge it:

```ts
document.addEventListener('mj-page-island-submit', (event) => {
    const { detail } = event as CustomEvent<PageIslandSubmitDetail>;
    event.preventDefault(); // claim the submission synchronously
    saveLead(detail.Fields).then(() => detail.Acknowledge(), (e) => detail.Reject('We could not save your registration.'));
});
```

No claiming listener, no acknowledgement within `FORM_SUBMIT_ACK_TIMEOUT_MS`, a `Reject(message)`, a
non-2xx, or a network failure leaves `data-form-state="error"` with `data-form-error` set to
`no-handler` / `timeout` / `rejected` / `http` / `network`: the entered values are kept, a
`role="alert"` message explains the failure, and the submit button becomes an enabled **Retry**.

## Security model

- **Validation rejects, sanitization strips.** `ValidatePageSpec` reports `UNSAFE_CONTENT`,
  `UNSAFE_URL`, `THEME_TOKEN_VALUE_UNSAFE`, duplicate/unsafe block IDs, unknown types, and nesting
  beyond `MAX_BLOCK_NESTING_DEPTH`. `SanitizePageSpec` produces a safe copy regardless.
- **URLs**: only `https:`, `http:`, site-relative, `#`, `?`, `mailto:`, `tel:` (and base64 raster
  `data:image/*` for image props). `javascript:`, `vbscript:`, `data:text/html`, SVG data URLs,
  protocol-relative `//host`, and whitespace/control-character smuggling are rejected — after HTML
  entity decoding.
- **Rich text**: allowlist tags/attributes, executable containers dropped with their content, no
  `style`/`on*`, `rel="noopener noreferrer"` on `target="_blank"`, always balanced.
- **CSS**: theme overrides must be `--mj-*` names with a conservative value grammar — no `;`, `{`,
  `}`, `url(`, `expression(`, `@import`, or comments.
- **CSP**: `default-src 'none'`; scripts `'nonce-…' 'strict-dynamic'`; styles nonce-only;
  `base-uri 'none'`; `object-src 'none'`; fail-closed `frame-ancestors`; island origins validated.
- **WCAG**: `CompileBrandKitCssVariables` merges `ThemeTokenOverrides` first, then audits key pairs
  on the effective colors against the EXACT (unrounded) ratio — 4.5:1 for normal text, muted text
  on background AND surface, and normal-size `Primary` links on background and surface; 3:1 only for
  large text / non-text UI. `RatioDisplay` (`FormatContrastRatio`) truncates for display, so
  `#76767f` on white reports `4.49` and fails rather than rounding to a false `4.50` pass and picks `--mj-page-on-primary` /
  `--mj-page-on-accent` (`#ffffff` or `#111111`) automatically; non-hex palette overrides are
  reported as unverifiable (`PassesAA: false`).
- **ORM bounds**: `MAX_PAGE_SLUG_LENGTH` (128) and `MAX_VARIANT_KEY_LENGTH` (64) match the
  `MJ: Pages.Slug` and `MJ: Split Test Variants.VariantKey` columns.

## Testing

```bash
cd packages/PublicPagesCore && pnpm run build && pnpm test
```
