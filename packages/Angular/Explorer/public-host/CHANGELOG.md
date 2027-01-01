# @memberjunction/ng-public-host

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [489bca4]
  - @memberjunction/public-pages-core@6.3.0-edge.9
  - @memberjunction/theme-engine@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [4a01865]
  - @memberjunction/public-pages-core@6.3.0-edge.8
  - @memberjunction/theme-engine@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 7724bcc: Support bare-root (`/`) hostname-to-public-page routing in `TryStartPublicPage` and `StartExplorer` via optional `HostnameRoutes` and `HasCachedSession` options. On a routed hostname, `PublicPageContext.StartSignIn()` opens `/?signin=1` so sign-in never loops back to `/p/<slug>`, OAuth callbacks are left at the root, and a route's optional `AppPath` sends a `?signin=1` or cached-session root visit to that Explorer path.
- Updated dependencies [7724bcc]
  - @memberjunction/public-pages-core@6.3.0-edge.7
  - @memberjunction/theme-engine@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- 77e695f: Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
- Updated dependencies [4924d0b]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
  - @memberjunction/theme-engine@6.3.0-edge.6
  - @memberjunction/public-pages-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- @memberjunction/theme-engine@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [d0fb2e8]
- Updated dependencies [bf49056]
  - @memberjunction/theme-engine@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- @memberjunction/theme-engine@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 81a62ec: Adds `@memberjunction/ng-public-host`, which serves public pages from Open Apps at `/p/<slug>` before sign-in, and `StartExplorer()` in the new `@memberjunction/ng-explorer-app/bootstrap` entry. A host's `main.ts` now only calls `StartExplorer()`: a path under `/p/` starts the public host, which loads only the page, and every other path starts Explorer as before. Start-up changes now reach a host with a package update. For a wrong address the public host shows the nearest error page an installed app ships, or its own. Public pages extend `BasePublicPage` and use `PublicPageContext` for the brand, MJAPI URLs, the sign-in link and `ShowNotFound()`. Explorer's service worker no longer answers `/p/` addresses, so the web host always receives them and can serve each page's own HTML file.
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
  - @memberjunction/theme-engine@6.3.0-edge.2
