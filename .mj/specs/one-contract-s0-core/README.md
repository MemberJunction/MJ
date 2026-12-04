# S0-Core: Shared MJ UI Primitives TS Core, 4-Surface Tracer Bullet & Gates G1–G7

- **Package:** `@memberjunction/ui-primitives-core` (`packages/UI/primitives-core`, `"mjUILayer": "runtime"`)
- **Primary Docs:** [Package README](../../../packages/UI/primitives-core/README.md) · [NAMING.md](../../../packages/UI/primitives-core/NAMING.md) · [Catalog Schema](../../../packages/UI/primitives-core/schemas/components.schema.json)

## Scope & Architecture

1. **Framework-Free Pure TypeScript Core (`./core`):**
   - `ComputeSurfaceProps` and `ComputeRowProps` enforce MJ#6673 Wave 0 semantics (`sunken` never interactive/selected, `.is-hover`/`.is-selected`, `SanitizeAxisSlug`, `--_mj-*` fallback variables, `ItemRole` union `'button' | 'option' | 'menuitem' | 'menuitemradio'`, roving tabindex keyboard state model, and `DOCUMENT` injection seam).
2. **Publishable Plain CSS (`./tokens.css`, `./primitives.css`):**
   - Zero raw hex/rgb/hsl literals (`oklch()` semantic palette + `color-mix()` in `tokens.css`; pure `var(--mj-...)` references in `primitives.css`).
   - `@layer reset, foundation, primitives;` cascade order, `-webkit-app-region: no-drag` on interactive primitives, and `xs` (`28px`), `sm` (`32px`), `md` (`40px`), `lg` (`52px`) + `44px` `@media (pointer: coarse)` touch targets.
3. **4-Surface Tracer Bullet:**
   - `./angular`: Angular 21 standalone components (`ViewEncapsulation.None`, `OnPush`, `inject(DOCUMENT)`, `@if/@for/@switch`, `computed()`, `Object.prototype.hasOwnProperty.call`, partial-Ivy `ngc` build, `mj-ui-layers-allow` documented exemptions).
   - `./react`: Plain Web React binding with `react-aria` hooks (`useHover`, `useFocusRing`, `mergeProps`) and `RovingGroup`.
   - `./component-spec`: P12 dedicated host `primitives` prop registry (`UIPrimitiveRegistry` / `ComponentSpecPrimitiveHostProps`) strictly isolated from user-authored `props.components`, verified with `WorkspaceOrgDirectorySpecComponent`.
   - `./react-native`: DOM-free React Native `MJSurface` / `MJRow` bindings compiled with `lib: ["ES2022"]` and verified with `@testing-library/react-native` under `environment: 'node'`.
4. **Deterministic Catalog & CI Gates G1–G7:**
   - **G1:** JSON Schema validation (`schemas/components.schema.json` via `ajv`).
   - **G2:** Byte-for-byte regenerate diff check on `catalog/components.json` and `catalog/ai-declarations.d.ts`.
   - **G3:** 4-surface cross-binding parity over multi-entity workspace fixtures (`bindings-parity-g3.test.ts` + `react-native-binding.test.tsx`).
   - **G4:** Single-input sensitivity probes across all 24 surface/row axes (`input-sensitivity-g4.test.ts`).
   - **G5:** `css-tree` CSS AST validation matching classes/tokens to catalog with zero hardcoded hex/rgb/hsl (`css-parser-g5.test.ts`).
   - **G6:** Headless Chromium Playwright + `@axe-core/playwright` across Angular, Web React, and ComponentSpec harnesses in light, dark, and coarse-pointer mobile modes (`tests/playwright/g6-surfaces-a11y.spec.ts`).
   - **G7:** Additive compatibility diff gate (`catalog-and-gates.test.ts`).
