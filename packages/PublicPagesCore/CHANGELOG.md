# @memberjunction/public-pages-core

## 6.3.0-edge.9

### Minor Changes

- 489bca4: Add native per-page password protection for MJ Pages, including reusable salted `scrypt` password hashing and memorable passcode generation in `@memberjunction/encryption`, additive SQL Server and PostgreSQL migrations for `MJ: Pages` (`IsPasswordProtected`, `PasswordHash`, `PasswordHint`, `PasswordUpdatedAt`), server-only field registration and snapshot omission across `@memberjunction/core` and the SQL Server / PostgreSQL data providers, strict server-side `PasswordHash` redaction and write guards in `MJPageEntityServer`, the `Pages: Set Page Password` server action, BrandKit-styled zero-leak SSR unlock gate with signed HttpOnly cookies and brute-force rate limiting in `PagesEdgeRouter`, and the Password Protection authoring panel in `@memberjunction/ng-pages` and the Pages Explorer dashboard.

## 6.3.0-edge.8

### Patch Changes

- 4a01865: Publish pinned Library artifacts and Media Studio cuts to MJ Pages. Authors can choose authenticated links, public snapshots, or both, with independent refresh schedules and display settings. Verify publisher permissions and signed snapshots before delivery, revalidate cached Pages, and bind media playback to current publication or guest access. Docs and Slides support per-embed chrome, and presentations play authorized media while keeping data blocks frozen.

## 6.3.0-edge.7

### Patch Changes

- 7724bcc: Support bare-root (`/`) hostname-to-public-page routing in `TryStartPublicPage` and `StartExplorer` via optional `HostnameRoutes` and `HasCachedSession` options. On a routed hostname, `PublicPageContext.StartSignIn()` opens `/?signin=1` so sign-in never loops back to `/p/<slug>`, OAuth callbacks are left at the root, and a route's optional `AppPath` sends a `?signin=1` or cached-session root visit to that Explorer path.

## 6.3.0-edge.6

### Minor Changes

- bcdf4ca: Add the `MJ: Page Widget Types` (`PageWidgetType`) registry entity (SQL Server + PostgreSQL migrations), declarative external widget registration, same-origin island `frame-src` CSP support, and island conversion beacon helpers in `@memberjunction/public-pages-core`, provider-scoped TTL-cached DB hydration across `PagesDataAccess`, `PagesEdgeRouter`, and MJ Pages actions in `@memberjunction/server`, and `BasePageWidgetConfigComponent` dynamic inspector + palette/preview/direct-publish wiring in `@memberjunction/ng-pages` and Web Studio (`PagesResourceComponent`).

### Patch Changes

- 77e695f: Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
