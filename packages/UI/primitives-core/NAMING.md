# MemberJunction UI Primitives Naming & Grammar Specification (`NAMING.md`)

Authoritative token, part, class, and state grammar enforced deterministically by `@memberjunction/ui-primitives-core` (`catalog/components.json` and Gate G5).

## 1. CSS Cascade Layers

`styles/tokens.css` declares the global layer order before any foundation or primitive rule:

```css
@layer reset, foundation, primitives;
```

- `reset`: legacy resets (lowest priority).
- `foundation`: semantic design tokens (`:root`, `[data-theme="dark"]`, `@media (pointer: coarse)`, and `.mj-surface-*` contrast-tier re-points).
- `primitives`: shared `.mj-surface*` and `.mj-row*` primitive styles (`styles/primitives.css`).
- Unlayered host CSS beats all three layers without `!important`.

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
| `components` | `row`, `surface` |
| `variants` | `base`, `disabled`, `elevated`, `interactive`, `lg`, `md`, `overlay`, `sm`, `sunken`, `xs` |
| `parts` | `body`, `content`, `footer`, `header`, `leading`, `trailing` |
| `properties` | `bg`, `border`, `border-style`, `border-width`, `gap`, `min-height`, `padding`, `padding-block`, `padding-inline`, `radius`, `radius-max`, `shadow`, `text` |
| `states` | `active`, `checked`, `disabled`, `error`, `focus`, `hover`, `selected` |

## 4. State Classes & Surface Levels

- **State classes:** `.is-hover` and `.is-selected` compounded onto `.mj-surface` and `.mj-row` (never `data-*` attributes).
- **Surface levels:** `sunken`, `base`, `elevated`, `overlay`.
  - `sunken` is a passive well and suppresses interactive, selected, and hover states.
  - Nested `.mj-surface .mj-surface` resets all Tier 3 `--mj-surface-*` instance overrides to `initial` so outer overrides never leak into nested surfaces.
- **Open axes:** `Tone` (`--mj-tone-<slug>-{bg,text,border}`) and `VisualRole` (`--mj-visual-role-<slug>-*`) are sanitized by `SanitizeAxisSlug` (`/^[a-z0-9-]+$/`).
- **Control heights:** `--mj-control-height-xs` (`28px`), `--mj-control-height-sm` (`32px`), `--mj-control-height-md` (`40px`), `--mj-control-height-lg` (`52px`); under `@media (pointer: coarse)`, `xs`, `sm`, and `md` resolve to `44px`.
