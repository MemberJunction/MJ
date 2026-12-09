# @memberjunction/ui-primitives-core

## 6.3.0-edge.3

### Patch Changes

- 839ee11: Add `@memberjunction/ui-primitives-core` implementing the framework-agnostic Lego `surface` and `row` core (`ComputeSurfaceProps`, `ComputeRowProps`), publishable `tokens.css`/`primitives.css`, 4-surface tracer bindings (Angular 21, plain Web React, ComponentSpec dedicated `lego` prop, and DOM-free React Native), deterministic catalog generator, and CI Gates G1-G7.
- ab313db: De-brand `@memberjunction/ui-primitives-core` to MJ UI Primitives and rename ComponentSpec host registry APIs to `props.primitives`, `UIPrimitiveRegistry`, `ComponentSpecPrimitiveHostProps`, `CreateUIPrimitiveRegistry`, and `CreateComponentSpecPrimitiveHostProps`.
- 59ab658: Deliver MJ UI Primitives Wave 1 (`badge`, `metric`, `card`, `stat-tile`, `icon`) across pure TypeScript core and all four rendering surfaces (Angular 21, Web React, ComponentSpec `props.primitives`, and DOM-free React Native), export deterministic cross-platform design tokens (`catalog/tokens.json` and `src/core/tokens.ts`), expand Gates G1–G7 with 100% core coverage and Playwright/axe-core verification, and declare `@layer reset, tokens, primitives, components, utilities;` in `@memberjunction/ng-explorer-app`.
- 70f63ab: Rename `--mj-metric-value-size` to `--mj-metric-font-size` before first publish so metric tokens use the `font-size` property word consistently, regenerate the primitive catalog, and make `plans/ui-foundation/NAMING.md` the single authority for the naming vocabulary.
- 7f9fcb8: Add deterministic UI primitives adoption audit script (`scripts/audit-ui-primitives-adoption.mjs`) and headless-CI-safe MobileApp preview verification script (`packages/MobileApp/scripts/verify-mobile-preview.mjs`) with full Vitest unit test coverage and updated package documentation.
