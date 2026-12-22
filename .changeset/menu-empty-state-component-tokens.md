---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-artifacts": patch
---

Expose unset Tier 3 component CSS custom properties on `mj-menu` (`--mj-menu-*`, `--mj-menu-item-*`, `--mj-menu-divider-*`) and `mj-empty-state` (`--mj-empty-state-*`) so host applications can restyle both components without targeting internal classes. Add an `Align` input (`'center' | 'start'`) to `mj-empty-state` and enforce a 44px minimum target height on `mj-menu-item` under `@media (pointer: coarse)` (WCAG 2.5.5). Both components look the same on their own on fine pointers. One behavior change on `mj-empty-state`: padding is now declared once on the host, so a consumer class that sets `padding` on an `inline`, `compact` or `large` empty state always wins. Before, it tied with the size rule and the result depended on which stylesheet loaded later, so an empty state styled that way can change padding. The artifact viewer Export menu now sets its width through `--mj-menu-min-width`.
