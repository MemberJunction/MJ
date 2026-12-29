# @memberjunction/ng-pages

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [7724bcc]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/public-pages-core@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-brand-kits@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- bcdf4ca: Add the `MJ: Page Widget Types` (`PageWidgetType`) registry entity (SQL Server + PostgreSQL migrations), declarative external widget registration, same-origin island `frame-src` CSP support, and island conversion beacon helpers in `@memberjunction/public-pages-core`, provider-scoped TTL-cached DB hydration across `PagesDataAccess`, `PagesEdgeRouter`, and MJ Pages actions in `@memberjunction/server`, and `BasePageWidgetConfigComponent` dynamic inspector + palette/preview/direct-publish wiring in `@memberjunction/ng-pages` and Web Studio (`PagesResourceComponent`).
- 1d34911: Web Studio app. New `metadata/applications/.web-studio-application.json` and `metadata/application-roles/.web-studio-application-roles.json` declare the `Web Studio` application with strictly four tabs — Pages, Brand Kits, Split Tests and Visitors — accessible to UI, Developer and Integration roles. The new `WebStudioDashboardsModule` (`@memberjunction/ng-dashboards/web-studio-dashboards.module`) adds three Explorer surfaces over keyset-paginated real data: `BrandKitsResource` (live WCAG 2.1 AA palette audit via `CompileBrandKitCssVariables`, typography scale, logo assets, NeverInvent guardrails, effective GenerationPolicy, version history, CSS token export and a confirmed `PublishBrandKitVersion`), `SplitTestsResource` (KPI cards, variants table with Beta-Binomial 95% credible intervals, P(best) and z-test p-values computed from latest `MJ: Split Test Snapshots` or live from assignments + human engagement events, cumulative conversion and posterior SVG charts, guardrail evaluation, confirmed Pause/Resume and Promote) and `VisitorsResource` (live engagement stream with identity, page, variant and machine-traffic classification, search + filters, KPI cards and a profile & consent inspector). Explorer lazy config and Angular bootstrap manifests register the module, `@memberjunction/ng-pages` fixes block-list label truncation beside move/delete actions, and `packages/IntegrationTests/world/web-studio-seed.mjs` seeds the synthetic `Northstar Labs / Summit 2027` world.
- b1f263f: Web Studio Home widgets, responsive split-test charts and persisted layout preferences.
  - `@memberjunction/ng-dashboard-viewer`: `ComponentConfigPanelComponent` now implements `OnInit` to invoke `loadComponents()` when adding a new part with `config === null` (previously `BaseConfigPanel.set config` skipped `initFromConfig` when `null === null`, leaving the Component picker empty until edited).
  - `@memberjunction/ng-pages`: `BuildLineChart` / `BuildIntervalChart` accept optional `LineChartOptions` / `IntervalChartOptions` (measured `Width`, `Height`/`RowHeight`, `MaxHeight`) and keep chart height bounded at any width; `<mj-split-test-analytics>` measures its chart containers with `ResizeObserver` and renders SVGs 1:1 with CSS pixels, so the charts no longer balloon on wide and ultrawide screens. It also adds a `ChartLayout` (`split` / `stacked`) toggle, collapsible `CollapsedPanels`, and tighter variants-table container queries. `<mj-brand-kit-overview>` gains collapsible `CollapsedSections`; `PagesWorkspaceComponent` gains a resizable/collapsible page rail and a resizable/collapsible composer-preview split, persisted via `UserInfoEngine`.
  - `@memberjunction/ng-dashboards`: four compiled `BaseDashboardPart` widgets (`WebStudioPagesWidget`, `WebStudioBrandKitsWidget`, `WebStudioSplitTestsWidget`, `WebStudioVisitorsWidget`), plus `LoadWebStudioDashboardsWidgets()`. Brand Kits, Split Tests and Visitors persist per-user preferences (last selection, collapsed sections and panels, chart layout, inspector width and collapse, pause state, filters) via `MJ: User Settings`, and Visitors gains a keyboard-accessible inspector splitter.
  - Metadata: four `MJ: Components` rows (`ExecutionMode: Compiled`, `Category: Web Studio`) in `metadata/applications/.web-studio-application.json`.

### Patch Changes

- 77e695f: Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
- 516f94f: Split tests: Bayesian per-arm auto-elimination (`P(best) < AutoEliminateThreshold`), manual `DropSplitTestVariant` / `RestoreSplitTestVariant` (with Web Studio Drop/Restore buttons), Expected Loss / Value Remaining / ROPE decision metrics with an expected-loss winner rule, and Top-Two Thompson Sampling, Epsilon-Greedy and Softmax bandit algorithms selectable via `SplitTest.Configuration.BanditAlgorithm`. No schema change: settings live in `SplitTest.Configuration`, elimination state in `SplitTestVariant.Configuration`.
- 2799136: Extract the Web Studio Brand Kit preview and Split Test analytics into reusable L2 widgets in `@memberjunction/ng-pages` — `<mj-brand-kit-overview>` (live WCAG 2.1 AA palette audit, typography, logos, NeverInvent, GenerationPolicy, optional usage summary, live `RefreshToken` recompute, malformed-JSON tolerant) and `<mj-split-test-analytics>` (KPIs, variants table, line + credible-interval charts, guardrails; 8 design-token series colors, de-collided end labels with leader lines and taller charts for 6+ arms, optional `AutoLoad` through `ProviderToUse`) — together with their L0 view-model, analytics, chart geometry and the shared keyset-paginated `LoadSplitTestAnalyticsData` loader. The Web Studio Brand Kits and Split Tests dashboards now render these widgets (Split Tests gains an "Open test" header action), and new custom `MJ: Brand Kits` and `MJ: Split Tests` entity forms lead with them. The moved helpers are no longer exported from `@memberjunction/ng-dashboards`; import them from `@memberjunction/ng-pages`. `MjEntityFormHostComponent` now forwards its bound `Provider` to every dynamically mounted form and form section, so their `ProviderToUse` honors the host's provider instead of falling back to the global `Metadata.Provider`.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/public-pages-core@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-brand-kits@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
