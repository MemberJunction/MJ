# S1-Primitives: MJ UI Primitives Wave 1 (`badge`, `metric`, `card`, `stat-tile`, `icon`), Cross-Platform Tokens & Explorer `@layer` Reset

- **Packages:** `@memberjunction/ui-primitives-core` (`packages/UI/primitives-core`, `"mjUILayer": "runtime"`), `@memberjunction/ng-explorer-app` (`packages/Angular/Explorer/explorer-app`, `"mjUILayer": "shell"`)
- **Primary Docs:** [Package README](../../../packages/UI/primitives-core/README.md) · [NAMING.md](../../../packages/UI/primitives-core/NAMING.md) · [Catalog JSON](../../../packages/UI/primitives-core/catalog/components.json) · [Tokens JSON](../../../packages/UI/primitives-core/catalog/tokens.json)

## Scope & Architecture

1. **Wave 1 Framework-Free Pure TypeScript Core (`./core`):**
   - `ComputeBadgeProps`: Tone, variant (`subtle` | `solid` | `outline`), size (`xs` | `sm` | `md`), dot indicator, icon slug, pill radius, interactive no-drag metadata, and ARIA attributes.
   - `ComputeMetricProps`: Label, formatted value, `FormattedDelta`, directional `Trend` (`up` | `down` | `flat`) with semantic tone & icon mapping, unit suffix, typography `Size`, compact `xs` `Density`, and accessible summary `AriaLabel`.
   - `ComputeCardProps`: Surface nesting level (`sunken` passive invariant), elevation, interactive clickable button semantics with `-webkit-app-region: no-drag` metadata, padding/gap/radius tokens, disabled state, and `header`/`body`/`footer` parts.
   - `ComputeStatTileProps`: Composite primitive delegating to `ComputeCardProps`, `ComputeMetricProps`, optional `ComputeBadgeProps`, optional `ComputeIconProps`, and pure SVG sparkline geometry metadata with compact `xs` desktop-widget density.
   - `ComputeIconProps` + `ResolveIconSvgPaths`: Semantic icon slug resolution across `xs`..`xl` (12px..32px) with WCAG 1.1.1 decorative (`aria-hidden="true"`) vs labelled (`role="img"` + `aria-label`) semantics.
2. **Cross-Platform Design Token Pipeline (`styles/tokens.css` → `catalog/tokens.json` & `src/core/tokens.ts`):**
   - Single source of truth in `styles/tokens.css` (`@layer foundation`, zero raw hex/rgb/hsl, `--mj-control-height-xs: 28px` reserved for Electron desktop titlebars and compact widgets, `--mj-icon-size-*`, `--mj-text-*`, `--mj-font-*`, and `@media (pointer: coarse)` 44px touch targets).
   - Deterministic `css-tree` token parser + CSS Color 4 OKLCH-to-sRGB resolver emitting `catalog/tokens.json` and pure-ES2022 `src/core/tokens.ts` for Wave S2 `MobileApp` and `RealtimeWidget` consumption.
3. **4-Surface Bindings:**
   - `./angular`: `MJBadgeComponent`, `MJMetricComponent`, `MJCardComponent` (+ part directives), `MJStatTileComponent` (+ slot directives), `MJIconComponent` (standalone, `OnPush`, `ViewEncapsulation.None`, `DOCUMENT` DI seam, `@if`/`@for` syntax).
   - `./react`: `Badge`, `Metric`, `Card` (+ `CardHeader`/`CardBody`/`CardFooter`), `StatTile`, `Icon` integrating `react-aria` hover/focus-ring hooks.
   - `./component-spec`: `UIPrimitiveRegistry` expanded with `Badge`, `Metric`, `Card`, `CardHeader`, `CardBody`, `CardFooter`, `StatTile`, `Icon` on host-controlled `props.primitives` strictly isolated from user `props.components`.
   - `./react-native`: DOM-free `MJBadge`, `MJMetric`, `MJCard`, `MJCardHeader`/`MJCardBody`/`MJCardFooter`, `MJStatTile`, `MJIcon`, and `ResolveNative*` helpers compiled under `lib: ["ES2022"]`.
4. **Explorer CSS Cascade Layer Ordering:**
   - `packages/Angular/Explorer/explorer-app/src/lib/styles.scss` declares `@layer reset, tokens, primitives, components, utilities;` at the top so Explorer reset styles never collide with `@layer primitives` when Angular and React surfaces coexist.
5. **Deterministic Catalog & CI Gates G1–G7:**
   - **G1:** JSON Schema validation (`schemas/components.schema.json`) for all 7 primitives.
   - **G2:** Byte-for-byte regenerate diff across `catalog/components.json`, `catalog/ai-declarations.d.ts`, `catalog/tokens.json`, and `src/core/tokens.ts`.
   - **G3:** 4-surface cross-binding parity across Angular, Web React, ComponentSpec `props.primitives`, and React Native.
   - **G4:** Single-input sensitivity checks across all 83 prop probes covering all 7 primitives.
   - **G5:** `css-tree` CSS AST validation ensuring zero hex/rgb/hsl literals, zero orphan `.mj-*` classes, `-webkit-app-region: no-drag`, `@layer` ordering, and complete coverage of all 7 primitives in `styles/primitives.css`.
   - **G6:** Headless Chromium Playwright + `@axe-core/playwright` harness verifying all 7 primitives in light, dark, and coarse-pointer mobile modes with 0 `pageErrors`, 0 `consoleErrors`, and 0 a11y violations.
   - **G7:** Additive catalog compatibility diff preserving Wave S0 `surface` and `row` contracts.
