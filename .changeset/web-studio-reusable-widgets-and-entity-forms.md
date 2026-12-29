---
"@memberjunction/ng-pages": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-base-forms": patch
---

Extract the Web Studio Brand Kit preview and Split Test analytics into reusable L2 widgets in `@memberjunction/ng-pages` — `<mj-brand-kit-overview>` (live WCAG 2.1 AA palette audit, typography, logos, NeverInvent, GenerationPolicy, optional usage summary, live `RefreshToken` recompute, malformed-JSON tolerant) and `<mj-split-test-analytics>` (KPIs, variants table, line + credible-interval charts, guardrails; 8 design-token series colors, de-collided end labels with leader lines and taller charts for 6+ arms, optional `AutoLoad` through `ProviderToUse`) — together with their L0 view-model, analytics, chart geometry and the shared keyset-paginated `LoadSplitTestAnalyticsData` loader. The Web Studio Brand Kits and Split Tests dashboards now render these widgets (Split Tests gains an "Open test" header action), and new custom `MJ: Brand Kits` and `MJ: Split Tests` entity forms lead with them. The moved helpers are no longer exported from `@memberjunction/ng-dashboards`; import them from `@memberjunction/ng-pages`. `MjEntityFormHostComponent` now forwards its bound `Provider` to every dynamically mounted form and form section, so their `ProviderToUse` honors the host's provider instead of falling back to the global `Metadata.Provider`.
