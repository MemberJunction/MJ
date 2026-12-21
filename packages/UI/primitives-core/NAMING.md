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
| `variants` | `bare`, `base`, `compact`, `disabled`, `dot`, `down`, `elevated`, `flat`, `frameless`, `interactive`, `lg`, `md`, `outline`, `overlay`, `pill`, `sm`, `solid`, `subtle`, `sunken`, `up`, `xl`, `xs` |
| `parts` | `badge`, `body`, `content`, `delta`, `footer`, `header`, `icon`, `indicator`, `label`, `leading`, `metric`, `sparkline`, `trailing`, `unit`, `value` |
| `properties` | `bg`, `border`, `border-style`, `border-width`, `color`, `font-size`, `gap`, `min-height`, `padding`, `padding-block`, `padding-inline`, `radius`, `radius-max`, `shadow`, `size`, `text` |
| `states` | `active`, `checked`, `disabled`, `error`, `focus`, `hover`, `selected` |

### Shared vs. Component-Local Vocabulary

`plans/ui-foundation/NAMING.md` holds the shared vocabulary. A word joins its tables once two components use it: `label` (`badge`, `metric`), `bare` and `frameless` (`surface`, `card`). A word only one primitive uses stays local to this file and `catalog/components.json` until a second component adopts it, and Gate G7 keeps it in the arrays above in the meantime.

- **Local parts:** `value` (`metric`), `badge` and `metric` (both on `stat-tile`).
- **Local properties:** `size` and `color` (`icon`), `radius-max` (`row`).
- **Local variants:** `dot`, `pill`, `subtle`, `solid` (`badge`), `up`, `down` (`metric`), `xl` (`icon`).

## 4. Token & Input Precedence Rules

The full text and reference implementations are in `plans/ui-foundation/NAMING.md` under "Token and input precedence".

- **A token beats a size or density default.** The unsized token (`--mj-<component>-<property>`) belongs to the default size: `md` on `stat-tile`, `sm` on `badge`. Every other size reads its sized token (`--mj-<component>-<size>-<property>`) before its size or density default. Compute helpers and stylesheets must not write an unconditional default into `--_mj-*` that shadows a set public token, and a composite (`stat-tile`) must not copy the private `--_mj-*` variables of the primitives inside it (`card`, `metric`) onto its own host. Public tokens still inherit: a `--mj-metric-gap` set on or above a stat-tile reaches the metric inside it. A compact metric (`Size="xs"` or `Density="xs"`; there is no `Compact` input) is the xs size, so it reads `--mj-metric-xs-gap` and `--mj-metric-xs-min-height`, not `--mj-metric-gap`.
- **An input that names the property beats the token.** `Padding`, `Gap`, `Radius` and `Pill` win over the matching public token, through `--_mj-<component>-explicit-<property>` (`surface`, `card`) or a modifier rule after the base rule (`badge` `Pill`). Inputs that only nudge a default as a side effect (`Dot`, `Icon` on `badge`) give way to a set `--mj-badge-gap`. The order is input, visual-role token, component token, default.
- **Known gaps**, where shipped code does not follow these rules yet and the token named does nothing in the case described:
  - `badge`: `.mj-badge-dot` and `.mj-badge-has-icon` in `styles/primitives.css` set a literal `gap` that shadows `--mj-badge-gap`. They move to `var(--mj-badge-gap, ...)` once the second rule is agreed. `padding-inline` has no sized token at `xs` and `md`.
  - `icon`: `--mj-icon-size` never takes effect. Every size class, the default `.mj-icon-md` included, sets `--_mj-icon-size` from `--mj-icon-size-<step>`, which is read first.
  - `row`: any `Density` other than `md` writes `--_mj-row-explicit-{min-height,padding-block,padding-inline}` with no condition, ahead of `--mj-row-min-height` and `--mj-row-padding-{block,inline}`, and there are no `--mj-row-<density>-*` tokens.
  - `metric`: `Density="sm"` and `Density="lg"` read the unsized `--mj-metric-min-height`, which belongs to `md`.
  - `surface`, `card`: a set `--mj-visual-role-<name>-padding` or `-radius` is read before the explicit `Padding` or `Radius` input. The input should win.

## 5. State Classes, Interactive No-Drag, Surface Levels & Scale Tokens

- **State classes:** `.is-hover` and `.is-selected` compounded onto `.mj-surface`, `.mj-row`, `.mj-card`, and `.mj-stat-tile` (never `data-*` attributes).
- **Surface / Card levels:** `sunken`, `base`, `elevated`, `overlay`, plus `bare` (draws no fill, border or shadow, and has no level tokens). `Frameless` is a separate boolean input that gives any level the same frame-free look.
  - `sunken` is a passive well and suppresses interactive, selected, and hover states.
  - Nested `.mj-surface .mj-surface` and `.mj-card .mj-card` reset Tier 3 instance overrides to `initial` so outer overrides never leak inward.
- **Interactive desktop readiness:** `.mj-surface-interactive`, `.mj-row-interactive`, `.mj-badge-interactive`, `.mj-card-interactive`, and `.mj-stat-tile-interactive` set `-webkit-app-region: no-drag`.
- **Open axes:** `Tone` (`--mj-tone-<slug>-{bg,text,border}`) and `VisualRole` (`--mj-visual-role-<slug>-*`) are sanitized by `SanitizeAxisSlug` (`/^[a-z0-9-]+$/`).
- **Control height scale:** `--mj-control-height-xs` (`28px`), `--mj-control-height-sm` (`32px`), `--mj-control-height-md` (`40px`), `--mj-control-height-lg` (`52px`); under `@media (pointer: coarse)`, `xs`, `sm`, and `md` resolve to `44px`.
  - `xs` is for Electron desktop titlebars, compact desktop chrome widgets, and the primitive defaults that already read it: the `md` badge (`--mj-badge-md-min-height` falls back to it), a compact metric (`Size="xs"` or `Density="xs"`), a stat-tile at `Size="xs"`, and a row at `Density="xs"`.
  - Never use `xs` for `mjButton`, form inputs, dropdowns, or toolbar controls. Those stay on `sm` (`32px`) or `md` (`40px`) on desktop.
  - Known gap: the coarse bump is on the token, so passive readers get it too. An `md` badge that is only an indicator goes from `28px` to `44px` on a touch device. Passive primitives should not inherit the bump; that is a code follow-up here, not a consumer workaround. The intended direction is a separate minimum target token that carries the `44px` bar under `pointer: coarse` and is read only by interactive controls, leaving `--mj-control-height-<step>` as the drawn size (see `plans/ui-foundation/NAMING.md`).
- **Icon size scale:** `--mj-icon-size-xs` (`12px`), `--mj-icon-size-sm` (`16px`), `--mj-icon-size-md` (`20px`), `--mj-icon-size-lg` (`24px`), `--mj-icon-size-xl` (`32px`). These size the glyph only. An interactive icon control still takes its clickable box from `--mj-control-height-<step>` or its component height token.
