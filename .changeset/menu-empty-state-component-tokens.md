---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-artifacts": patch
---

Expose unset Tier 3 component CSS custom properties on `mj-menu` (`--mj-menu-*`, `--mj-menu-item-*`, `--mj-menu-divider-*`) and `mj-empty-state` (`--mj-empty-state-*`) so host applications can restyle both components without targeting internal classes. Add an `Align` input (`'center' | 'start'`) to `mj-empty-state` and enforce a 44px minimum target height on `mj-menu-item` under `@media (pointer: coarse)` (WCAG 2.5.5). Defaults on fine pointers remain visually unchanged. The artifact viewer Export menu now sets its width through `--mj-menu-min-width`.
