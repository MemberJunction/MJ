# MemberJunction UI Primitives Naming & Grammar Specification (`NAMING.md`)

The naming vocabulary is defined in `plans/ui-foundation/NAMING.md`. This file is a summary of the subset enforced by `@memberjunction/ui-primitives-core` (`catalog/components.json` and Gate G5).

## 1. CSS Cascade Layers

`styles/tokens.css` declares the global layer order before any foundation or primitive rule:

```css
@layer reset, foundation, primitives;
```

- `reset`: legacy resets (lowest priority).
- `foundation`: semantic design tokens (`:root`, `[data-theme="dark"]`, `@media (pointer: coarse)`, and `.mj-surface-*` contrast-tier re-points).
- `primitives`: shared `.mj-surface*`, `.mj-row*`, `.mj-badge*`, `.mj-metric*`, `.mj-card*`, `.mj-stat-tile*`, and `.mj-icon*` primitive styles (`styles/primitives.css`).
- Unlayered host CSS beats all layers without `!important`.

In MJ Explorer (`packages/Angular/Explorer/explorer-app/src/lib/styles.scss`), the shell declares:

```scss
@layer reset, foundation, tokens, primitives, components, utilities;
```

so Explorer resets never collide with `@layer primitives` when Angular and React surfaces coexist.

## 2. Three-Tier Public Token Grammar

Every public custom property follows:

```text
--mj-<component>[-<variant>][-<part>]-<property>[-<condition>][-<interaction>]
```

Private working variables use `--_mj-<component>-...` (never part of the public API).

## 3. The Five Closed Grammar Arrays

`catalog/components.json` exports the deterministic `grammar` object consumed by Gate G5 and design-system linters:

| Array | Values |
| --- | --- |
| `components` | `badge`, `card`, `icon`, `metric`, `row`, `stat-tile`, `surface` |
| `variants` | `base`, `compact`, `disabled`, `dot`, `down`, `elevated`, `flat`, `interactive`, `lg`, `md`, `outline`, `overlay`, `pill`, `sm`, `solid`, `subtle`, `sunken`, `up`, `xl`, `xs` |
| `parts` | `badge`, `body`, `content`, `delta`, `footer`, `header`, `icon`, `indicator`, `label`, `leading`, `metric`, `sparkline`, `trailing`, `unit`, `value` |
| `properties` | `bg`, `border`, `border-style`, `border-width`, `color`, `font-size`, `gap`, `min-height`, `padding`, `padding-block`, `padding-inline`, `radius`, `radius-max`, `shadow`, `size`, `text` |
| `states` | `active`, `checked`, `disabled`, `error`, `focus`, `hover`, `selected` |

## 4. State Classes, Interactive No-Drag & Surface Levels

- **State classes:** `.is-hover` and `.is-selected` compounded onto `.mj-surface`, `.mj-row`, `.mj-card`, and `.mj-stat-tile` (never `data-*` attributes).
- **Surface / Card levels:** `sunken`, `base`, `elevated`, `overlay`.
  - `sunken` is a passive well and suppresses interactive, selected, and hover states.
  - Nested `.mj-surface .mj-surface` and `.mj-card .mj-card` reset Tier 3 instance overrides to `initial` so outer overrides never leak inward.
- **Interactive desktop readiness:** `.mj-surface-interactive`, `.mj-row-interactive`, `.mj-badge-interactive`, `.mj-card-interactive`, and `.mj-stat-tile-interactive` set `-webkit-app-region: no-drag`.
- **Open axes:** `Tone` (`--mj-tone-<slug>-{bg,text,border}`) and `VisualRole` (`--mj-visual-role-<slug>-*`) are sanitized by `SanitizeAxisSlug` (`/^[a-z0-9-]+$/`).
- **Control heights:** `--mj-control-height-xs` (`28px`, reserved for Electron desktop titlebars and compact widgets), `--mj-control-height-sm` (`32px`), `--mj-control-height-md` (`40px`), `--mj-control-height-lg` (`52px`); under `@media (pointer: coarse)`, `xs`, `sm`, and `md` resolve to `44px`.
- **Icon sizes:** `--mj-icon-size-xs` (`12px`), `--mj-icon-size-sm` (`16px`), `--mj-icon-size-md` (`20px`), `--mj-icon-size-lg` (`24px`), `--mj-icon-size-xl` (`32px`).
