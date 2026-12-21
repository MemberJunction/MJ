---
"@memberjunction/public-pages-core": patch
"@memberjunction/ng-public-host": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/ng-pages": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-explorer-core": patch
---

Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
