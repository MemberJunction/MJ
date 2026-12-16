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
| BrandKit CSS | `CompileBrandKitCssVariables`, `ContrastRatio`, `RelativeLuminance`, `PickAccessibleForeground` |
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
- **WCAG**: `CompileBrandKitCssVariables` audits key pairs (AA 4.5:1 text, 3:1 UI) and picks
  `--mj-page-on-primary` / `--mj-page-on-accent` (`#ffffff` or `#111111`) automatically.

## Testing

```bash
cd packages/PublicPagesCore && pnpm run build && pnpm test
```
