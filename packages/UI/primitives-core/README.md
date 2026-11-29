# `@memberjunction/ui-primitives-core`

Framework-agnostic MJ UI Primitives Wave S0 core (`surface` and `row`), publishable semantic CSS artifacts (`tokens.css` and `primitives.css`), 4-surface tracer bindings (Angular 21, plain Web React, ComponentSpec dedicated `primitives` prop, and DOM-free React Native), deterministic catalog generator, and CI Gates G1–G7.

- **Layer declaration:** `"mjUILayer": "runtime"` (L0 pure TypeScript core)
- **Naming grammar:** See [NAMING.md](./NAMING.md)
- **Specification:** See [.mj/specs/one-contract-s0-core/README.md](../../../.mj/specs/one-contract-s0-core/README.md)

## Subpath Exports

| Subpath | Purpose | Framework Coupling |
| --- | --- | --- |
| `@memberjunction/ui-primitives-core` | Root barrel (`core` + `catalog`) | None (pure TS) |
| `@memberjunction/ui-primitives-core/core` | `ComputeSurfaceProps`, `ComputeRowProps`, `SanitizeAxisSlug`, roving tabindex model, `DOCUMENT` seam, descriptors | None (`lib: ["ES2022"]`) |
| `@memberjunction/ui-primitives-core/angular` | Angular 21 standalone components (`mj-surface`, `mj-row`, `mj-workspace-member-surface`) + named part directives (`[mjSurfaceHeader]`, `[mjRowLeading]`, etc.) | Optional `@angular/core` |
| `@memberjunction/ui-primitives-core/react` | Plain Web React `Surface`, `Row`, `RovingGroup`, named parts, React Aria hover/focus-ring hooks | Optional `react`, `react-dom`, `react-aria` |
| `@memberjunction/ui-primitives-core/component-spec` | P12 dedicated host `primitives` prop registry (`UIPrimitiveRegistry`, `CreateUIPrimitiveRegistry`, `CreateComponentSpecPrimitiveHostProps`) isolated from user `components`, plus multi-entity `WorkspaceOrgDirectorySpecComponent` | Optional `react` |
| `@memberjunction/ui-primitives-core/react-native` | DOM-free React Native `MJSurface`, `MJRow`, named parts, token style resolvers (`ResolveNativeSurfaceStyle`, `ResolveNativeRowStyle`) | Optional `react`, `react-native` |
| `@memberjunction/ui-primitives-core/catalog` | Deterministic `components.json` + AI declaration generator and Gates G1, G2, G4, G5, G7 | Node (`ajv`, `css-tree`) |
| `@memberjunction/ui-primitives-core/tokens.css` | Layer order (`@layer reset, foundation, primitives;`), light/dark semantic tokens (`oklch()`), `xs`/`sm`/`md`/`lg` + coarse-pointer `44px` tokens | Plain CSS |
| `@memberjunction/ui-primitives-core/primitives.css` | `@layer primitives` rules for `.mj-surface*`, `.mj-row*`, `.is-hover`, `.is-selected`, `-webkit-app-region: no-drag`, and nested Tier 3 resets | Plain CSS |
| `@memberjunction/ui-primitives-core/components.json` | Sorted-key, timestamp-free component & grammar catalog | JSON |

## Core Contracts

### `ComputeSurfaceProps(input)`
- Enforces `Level` (`sunken`, `base`, `elevated`, `overlay`, or open slug).
- Guarantees **`sunken` is never interactive, hovered, or selected** (`IsInteractive = false`, `IsSelected = false`, `IsHovered = false`).
- Uses `.is-hover` and `.is-selected` state classes (never `data-*`).
- Sanitizes all open axes via `SanitizeAxisSlug(value, fallback)` and emits `--_mj-*` fallback custom properties so invalid values cannot cause CSS IACVT.

### `ComputeRowProps(input)`
- Supports `Density` (`xs`, `sm`, `md`, `lg`, or custom slug) mapped to `--mj-control-height-*` (`28px`/`32px`/`40px`/`52px` desktop, `44px` for `xs`/`sm`/`md` under `@media (pointer: coarse)`).
- Supports `ItemRole: 'button' | 'option' | 'menuitem' | 'menuitemradio'`, computing ARIA roles, `aria-selected`, `aria-checked`, `aria-pressed`, `aria-disabled`, and composite roving `tabindex` (`0` vs `-1`).
- Interactive primitives apply `-webkit-app-region: no-drag` for Electron / desktop readiness.

### `DOCUMENT` Injection Seam
`ResolveDocument(providedDoc?)` and `EnsurePrimitiveStylesheet(doc, styleId, cssText, nonce?)` never read bare `window.document`. Angular bindings inject `DOCUMENT`, while React Native passes/resolves `null` safely.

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
