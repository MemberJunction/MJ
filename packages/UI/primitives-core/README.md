# `@memberjunction/ui-primitives-core`

Framework-agnostic MJ UI Primitives Wave S0 + Wave 1 core (`surface`, `row`, `badge`, `metric`, `card`, `stat-tile`, `icon`), publishable semantic CSS artifacts (`tokens.css` and `primitives.css`), deterministic cross-platform token exports (`catalog/tokens.json` and `src/core/tokens.ts`), 4-surface bindings (Angular 21, plain Web React, ComponentSpec dedicated `primitives` prop, and DOM-free React Native), deterministic catalog generator, and CI Gates G1–G7.

- **Layer declaration:** `"mjUILayer": "runtime"` (L0 pure TypeScript core)
- **Naming grammar:** See [NAMING.md](./NAMING.md)
- **Specifications:**
  - Wave S0: [.mj/specs/one-contract-s0-core/README.md](../../../.mj/specs/one-contract-s0-core/README.md)
  - Wave 1: [.mj/specs/one-contract-s1-primitives/README.md](../../../.mj/specs/one-contract-s1-primitives/README.md)

## Subpath Exports

| Subpath | Purpose | Framework Coupling |
| --- | --- | --- |
| `@memberjunction/ui-primitives-core` | Root barrel (`core` + `catalog`) | None (pure TS) |
| `@memberjunction/ui-primitives-core/core` | `ComputeSurfaceProps`, `ComputeRowProps`, `ComputeBadgeProps`, `ComputeMetricProps`, `ComputeCardProps`, `ComputeStatTileProps`, `ComputeIconProps`, `MJ_TOKENS_*`, `MJ_RESOLVED_TOKENS_*`, `SanitizeAxisSlug`, roving tabindex model, `DOCUMENT` seam, descriptors | None (`lib: ["ES2022"]`) |
| `@memberjunction/ui-primitives-core/angular` | Angular 21 standalone components (`mj-surface`, `mj-row`, `mj-badge`, `mj-metric`, `mj-card`, `mj-stat-tile`, `mj-icon`, `mj-workspace-member-surface`) + named part directives | Optional `@angular/core` |
| `@memberjunction/ui-primitives-core/react` | Plain Web React `Surface`, `Row`, `RovingGroup`, `Badge`, `Metric`, `Card`, `StatTile`, `Icon`, named parts, React Aria hover/focus-ring hooks | Optional `react`, `react-dom`, `react-aria` |
| `@memberjunction/ui-primitives-core/component-spec` | P12 dedicated host `primitives` prop registry (`UIPrimitiveRegistry` covering `Surface`, `Row`, `Badge`, `Metric`, `Card`, `StatTile`, `Icon` + parts) isolated from user `components` | Optional `react` |
| `@memberjunction/ui-primitives-core/react-native` | DOM-free React Native `MJSurface`, `MJRow`, `MJBadge`, `MJMetric`, `MJCard`, `MJStatTile`, `MJIcon`, named parts, and `ResolveNative*` token style helpers | Optional `react`, `react-native` |
| `@memberjunction/ui-primitives-core/catalog` | Deterministic `components.json`, `ai-declarations.d.ts`, `tokens.json`, and `src/core/tokens.ts` generators plus Gates G1, G2, G4, G5, G7 | Node (`ajv`, `css-tree`) |
| `@memberjunction/ui-primitives-core/tokens.css` | Layer order (`@layer reset, foundation, primitives;`), light/dark semantic tokens compiled from Explorer's `_tokens.scss` inside `@layer foundation`, typography/icon scales, `xs`/`sm`/`md`/`lg` + coarse-pointer `44px` tokens | Plain CSS |
| `@memberjunction/ui-primitives-core/primitives.css` | `@layer primitives` rules for all 7 primitives, `.is-hover`, `.is-selected`, `-webkit-app-region: no-drag`, and nested Tier 3 resets | Plain CSS |
| `@memberjunction/ui-primitives-core/components.json` | Sorted-key, timestamp-free component & grammar catalog | JSON |
| `@memberjunction/ui-primitives-core/tokens.json` | Sorted-key, timestamp-free cross-platform light/dark/coarse-pointer & resolved sRGB token export | JSON |

## Core Contracts

### Wave S0 (`ComputeSurfaceProps`, `ComputeRowProps`)
- `ComputeSurfaceProps(input)`: Enforces `Level` (`sunken`, `base`, `elevated`, `overlay`, or open slug), guaranteeing `sunken` is never interactive, hovered, or selected.
- `ComputeRowProps(input)`: Supports `Density` (`xs`, `sm`, `md`, `lg`), `ItemRole`, ARIA state, and composite roving `tabindex` (`0` vs `-1`).

### Wave 1 (`ComputeBadgeProps`, `ComputeMetricProps`, `ComputeCardProps`, `ComputeStatTileProps`, `ComputeIconProps`)
- `ComputeBadgeProps(input)`: Computes `Tone`, `Variant` (`subtle` | `solid` | `outline`), `Size` (`xs` | `sm` | `md`), `Dot`, `Icon`, `Pill`, interactive button/no-drag metadata, and `AriaLabel`.
- `ComputeMetricProps(input)`: Formats `Label`, `Value`, `FormattedDelta`, `Trend` (`up` | `down` | `flat`) with trend icon/tone mapping, `Unit`, `Size`, compact `xs` `Density` (`--mj-control-height-xs`), and accessible summary `AriaLabel`.
- `ComputeCardProps(input)`: Computes surface `Level`/`Elevation`, `Interactive` (`-webkit-app-region: no-drag` metadata, `role="button"`), `Pressed` (`aria-pressed`, for toggles only: leave it unset when activating the card navigates), `Disabled`, `Padding`, `Gap`, `Radius`, `Tone`, `VisualRole`, and `sunken` guards.
- `ComputeStatTileProps(input)`: Composes `ComputeCardProps` + `ComputeMetricProps` + optional `ComputeBadgeProps` + `ComputeIconProps` + pure sparkline polyline geometry (`Sparkline`), supporting interactive states and compact `xs` desktop-widget sizing.
- `ComputeIconProps(input)`: Computes `Name`, `Size` (`xs` | `sm` | `md` | `lg` | `xl` mapped to 12/16/20/24/32px), `Tone`, and WCAG 1.1.1 decorative (`aria-hidden="true"`) vs labelled (`role="img"` + `aria-label`) semantics.

### `DOCUMENT` Injection Seam
`ResolveDocument(providedDoc?)` and `EnsurePrimitiveStylesheet(doc, styleId, cssText, nonce?)` never read bare `window.document`. Angular bindings inject `DOCUMENT`, while React Native resolves `null` safely.

## Commands

```bash
pnpm --filter @memberjunction/ui-primitives-core run build
pnpm --filter @memberjunction/ui-primitives-core run test:types
pnpm --filter @memberjunction/ui-primitives-core run test
pnpm --filter @memberjunction/ui-primitives-core run test:coverage
pnpm --filter @memberjunction/ui-primitives-core run catalog:generate
pnpm --filter @memberjunction/ui-primitives-core run gates:run
pnpm --filter @memberjunction/ui-primitives-core run test:e2e
```

## Adoption Audit & Mobile Preview Verification

### Workspace Primitives Adoption Audit

`scripts/audit-ui-primitives-adoption.mjs` deterministically walks `<root>/packages` (skipping `node_modules`, `dist`, and `.git`) and reports sorted per-package and total counts for:

- Angular / Web primitive tags: `<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-metric>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`
- ComponentSpec dedicated registry references: `props.primitives`
- Direct package imports: `@memberjunction/ui-primitives-core` (all subpaths and CSS imports)

```bash
# Human-readable summary against the MJ monorepo
node scripts/audit-ui-primitives-adoption.mjs

# Deterministic JSON breakdown against MJ or a sibling OpenApp repo
node scripts/audit-ui-primitives-adoption.mjs --json
node scripts/audit-ui-primitives-adoption.mjs --root=/path/to/bizapps-tasks --json

# Run unit tests for the adoption auditor
pnpm run test:scripts
```

### React Native / Expo Preview Verification

For React Native hosts consuming `@memberjunction/ui-primitives-core/react-native`, run the headless-CI-safe preview verifier in [`packages/MobileApp`](../MobileApp/README.md#headless-preview--primitives-verification):

```bash
node packages/MobileApp/scripts/verify-mobile-preview.mjs --json
```
