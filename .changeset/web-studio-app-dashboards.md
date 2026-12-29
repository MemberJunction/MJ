---
"@memberjunction/core": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-pages": minor
---

Web Studio app. New `metadata/applications/.web-studio-application.json` and `metadata/application-roles/.web-studio-application-roles.json` declare the `Web Studio` application with strictly four tabs — Pages, Brand Kits, Split Tests and Visitors — accessible to UI, Developer and Integration roles. The new `WebStudioDashboardsModule` (`@memberjunction/ng-dashboards/web-studio-dashboards.module`) adds three Explorer surfaces over keyset-paginated real data: `BrandKitsResource` (live WCAG 2.1 AA palette audit via `CompileBrandKitCssVariables`, typography scale, logo assets, NeverInvent guardrails, effective GenerationPolicy, version history, CSS token export and a confirmed `PublishBrandKitVersion`), `SplitTestsResource` (KPI cards, variants table with Beta-Binomial 95% credible intervals, P(best) and z-test p-values computed from latest `MJ: Split Test Snapshots` or live from assignments + human engagement events, cumulative conversion and posterior SVG charts, guardrail evaluation, confirmed Pause/Resume and Promote) and `VisitorsResource` (live engagement stream with identity, page, variant and machine-traffic classification, search + filters, KPI cards and a profile & consent inspector). Explorer lazy config and Angular bootstrap manifests register the module, `@memberjunction/ng-pages` fixes block-list label truncation beside move/delete actions, and `packages/IntegrationTests/world/web-studio-seed.mjs` seeds the synthetic `Northstar Labs / Summit 2027` world.
